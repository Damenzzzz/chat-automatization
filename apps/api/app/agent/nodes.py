import asyncio
import re
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

import structlog
from langchain_core.messages import AIMessage, HumanMessage, RemoveMessage
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.booking import BOOKING_TOOLS
from app.agent.graph import MAX_RETRIES, MAX_TOOL_HOPS
from app.agent.guard import NO_TERMS, check_reply, promises_manager
from app.agent.llmcall import call_llm
from app.agent.look import (
    MAX_LOOK,
    REPLIES,
    PhotoLook,
    described,
    is_exact,
    look_messages,
    outcome_of,
    photo_errors,
    photo_label,
    photo_notes,
    says_nothing_more,
)
from app.agent.pricing import CHEAPER, cheaper_note, cheapest_shown, missing_price_note, priced
from app.agent.prompt import ShopProfile, load_profile
from app.agent.respond import (
    FALLBACK,
    ai_message,
    build_messages,
    pick_model_and_thinking,
    tool_message,
)
from app.agent.session import new_session, session_start
from app.agent.state import ChatState, step
from app.agent.tools import (
    TOOLS,
    WAIT_TOOL,
    ToolBox,
    ToolOutcome,
    merge_context,
    placed_lead,
    product_item,
)
from app.agent.understand import (
    MAX_INPUT_CHARS,
    SEARCH_LANG,
    SMALLTALK_SHORTCUT,
    Understanding,
    heuristic,
    is_injection,
    merge_slots,
    router_messages,
    said_with_photos,
    shop_terms,
)
from app.billing.alerts import NOTIFY_OWNER, balance_alert
from app.billing.ledger import charge_reply, estimated_reply_price, get_balance, reply_cost
from app.catalog.hotwords import catalog_hotwords
from app.catalog.photos import load_photo, photo_version
from app.chains.events import note_unanswered
from app.channels.outgoing import MAX_CARDS, WEB_CARDS, mentioned_products, product_card
from app.channels.types import ChannelError, Media, OutgoingMessage, ProductCard
from app.core.config import get_settings
from app.core.images import ImageRejectedError
from app.core.poke import poke
from app.core.queue import Queue
from app.core.storage import Storage
from app.db.session import tenant_session
from app.leads import OPEN_LEAD
from app.llm import LLM, ImagePart, LLMError, Tool, ToolCall
from app.mlclient import MLError, Transcript
from app.models import BotProfile, Channel, Conversation, Lead, Message, Product, Tenant, Unanswered
from app.niches import SHOP_OWNED_RULES
from app.photos import (
    PhotoError,
    attach_photos,
    photo_id_for,
    read_photo,
    save_photo,
    too_many_photos,
)
from app.search.lang import catalog_lang, detect_lang, question_lang
from app.search.types import SearchML

GENERIC_PRODUCT_QUESTION = re.compile(
    r"(?:а\s+)?(?:(?:это|он|она)\s+)?(?:сколько(?:\s+(?:это\s+)?стоит)?|есть\s+ли\s+в\s+наличии|"
    r"есть\s+в\s+наличии|в\s+наличии|(?:какая\s+)?цена|стоимость|бағасы\s+қанша|қанша\s+тұрады|бар\s+ма)"
    r"[\s?!.]*",
    re.IGNORECASE,
)


def page_title(state: ChatState) -> str:
    return (state.get("page") or {}).get("title", "")


def page_search_query(query: str, question: str, title: str) -> str:
    """Без модели страница помогает только вопросу, в котором товара точно нет."""
    if title and GENERIC_PRODUCT_QUESTION.fullmatch(question.strip()):
        return title
    return query


log = structlog.get_logger()


VOICE_PLACEHOLDER = "[голосовое сообщение]"
MAX_RECENT = 8
CATALOG_SAMPLE = 30
EARLIER_MESSAGES = 6
MAX_RECENT_SLOTS = 60
BOOKING_ITEMS = ("slot", "appointment")
FOLLOW_UP_PICK = 3
LEADS_KNOWN_FOR = timedelta(days=1)
MAX_PLACED_LEADS = 3
PAUSE_REPLY = {
    "ru": "Спасибо за сообщение! Менеджер скоро вам ответит.",
    "kk": "Хабарламаңызға рақмет! Менеджер жақын арада жауап береді.",
}
PAUSE_REASONS = {
    "no_balance": "баланс магазина закончился",
    "rate_limit": "покупатель превысил лимит ответов бота в час",
}


def tools_for(profile: ShopProfile) -> list[Tool]:
    tools = TOOLS + BOOKING_TOOLS if profile.booking else list(TOOLS)
    return [*tools, WAIT_TOOL] if profile.waits else tools


class AgentML(SearchML, Protocol):
    async def transcribe(
        self, audio: bytes, mime_type: str | None = None, hotwords: str | None = None
    ) -> Transcript: ...


class ChannelPort(Protocol):
    async def send(
        self, channel_id: uuid.UUID, customer_external_id: str, message: OutgoingMessage
    ) -> None: ...

    async def download(self, channel_id: uuid.UUID, media: Media) -> bytes: ...


@dataclass
class AgentDeps:
    llm: LLM | None
    ml: AgentML
    queue: Queue
    channels: ChannelPort | None = None
    storage: Storage | None = None
    extra: dict[str, Any] = field(default_factory=dict)


def remembered_slots(state: ChatState) -> list[dict[str, Any]]:
    """Время и записи, о которых говорили: бот может сослаться на них в следующем сообщении."""
    items = [
        {k: v for k, v in c.items() if k != "recent"}
        for c in state.get("context", [])
        if c.get("type") in BOOKING_ITEMS
    ]
    return list({c["id"]: c for c in items}.values())[-MAX_RECENT_SLOTS:]


def last_human(state: ChatState) -> str:
    for message in reversed(state.get("messages", [])):
        if isinstance(message, HumanMessage):
            return str(message.content)
    return ""


def asked(state: ChatState) -> str:
    """Вопрос для списка неотвеченных: у фото без подписи своих слов нет."""
    last = next((m for m in reversed(state["messages"]) if isinstance(m, HumanMessage)), None)
    return said_with_photos(last) if last else ""


def confirmed_delivery(state: ChatState, stored: dict[str, Any]) -> ChatState:
    return {
        "reply": stored["reply"],
        "send_failed": False,
        "trace": [t for t in state.get("trace", []) if t["node"] != "send"] + [stored["send"]],
    }


class AgentNodes:
    def __init__(self, deps: AgentDeps) -> None:
        self.deps = deps
        self.background: set[asyncio.Future[None]] = set()

    def tenant(self, state: ChatState) -> uuid.UUID:
        return uuid.UUID(state["tenant_id"])

    async def recall(self, session: AsyncSession, ids: list[str]) -> list[dict[str, Any]]:
        if not ids:
            return []
        rows = await session.scalars(
            select(Product).where(Product.id.in_([uuid.UUID(i) for i in ids]), Product.is_active)
        )
        found = {str(p.id): p for p in rows}
        return [{**product_item(found[i]), "recent": True} for i in ids if i in found]

    async def placed_leads(self, session: AsyncSession, state: ChatState) -> list[dict[str, Any]]:
        """Заказ с карточки на сайте оформлен мимо модели: без этого она о нём не знает."""
        if state.get("channel") != "web" or not state.get("channel_id") or state.get("sandbox"):
            return []
        rows = await session.scalars(
            select(Lead)
            .where(
                Lead.conversation_id == uuid.UUID(state["conversation_id"]),
                Lead.status.in_(OPEN_LEAD),
                Lead.created_at >= func.now() - LEADS_KNOWN_FOR,
            )
            .order_by(Lead.created_at.desc())
            .limit(MAX_PLACED_LEADS)
        )
        return [placed_lead(lead) for lead in rows]

    async def ingest(self, state: ChatState) -> dict[str, Any]:
        conversation_id = uuid.UUID(state["conversation_id"])
        text = last_human(state)
        external_id = state.get("external_id")
        duplicate: str | None = None
        fresh_session = new_session(state.get("messages", []))
        catalog: str | None = None
        rules: dict[str, Any] | None = None
        recalled: list[dict[str, Any]] = []
        booking: list[dict[str, Any]] = []
        placed: list[dict[str, Any]] = []
        async with tenant_session(self.tenant(state)) as session:
            mode = await session.scalar(
                select(Conversation.mode)
                .where(Conversation.id == conversation_id)
                .with_for_update(key_share=True)
            )
            shop_paused = not state.get("sandbox") and bool(
                await session.scalar(
                    select(Tenant.bot_paused).where(Tenant.id == self.tenant(state))
                )
            )
            channel_paused = bool(
                not state.get("sandbox")
                and state.get("channel_id")
                and await session.scalar(
                    select(Channel.paused).where(Channel.id == uuid.UUID(state["channel_id"]))
                )
            )
            message = None
            if external_id:
                message = await session.scalar(
                    select(Message)
                    .where(
                        Message.conversation_id == conversation_id,
                        Message.role == "customer",
                        Message.external_id == external_id,
                    )
                    .limit(1)
                )
            if message is not None:
                duplicate = await self.repeated(session, message)
                if duplicate == "uncertain":
                    await session.execute(
                        update(Conversation)
                        .where(Conversation.id == conversation_id, Conversation.mode == "bot")
                        .values(mode="human")
                    )
                    message.trace = {"delivery": "uncertain"}
            else:
                message = Message(
                    tenant_id=self.tenant(state),
                    conversation_id=conversation_id,
                    role="customer",
                    content=text or None,
                    media={"items": state["media"]} if state.get("media") else None,
                    external_id=external_id,
                    trace={"page": state["page"]} if state.get("page") else None,
                )
                session.add(message)
                await session.flush()
                names = await session.scalars(
                    select(Product.name).where(Product.is_active).limit(CATALOG_SAMPLE)
                )
                catalog = catalog_lang(list(names))
                rules = await session.scalar(select(BotProfile.rules).where(BotProfile.is_active))
                if not fresh_session:
                    recalled = await self.recall(session, state.get("recent_products", []))
                    booking = [{**c, "recent": True} for c in state.get("recent_slots", [])]
                placed = await self.placed_leads(session, state)
                await session.execute(
                    update(Conversation)
                    .where(Conversation.id == conversation_id)
                    .values(last_message_at=func.now())
                )
        if not state.get("sandbox"):
            await poke(state["tenant_id"])
        if duplicate:
            log.warning("agent.turn_repeated", conversation_id=str(conversation_id), was=duplicate)
            stored = message.trace or {}
            if duplicate == "sent" and stored.get("delivery") == "sent":
                return {
                    "duplicate": "sent",
                    "human_mode": mode == "human",
                    "customer_message_id": str(message.id),
                    **confirmed_delivery(state, stored),
                }
            return {
                "duplicate": "done" if duplicate == "uncertain" else duplicate,
                "human_mode": mode == "human" or duplicate == "uncertain",
                "reply": state.get("reply") if duplicate == "sent" else None,
                "customer_message_id": str(message.id),
            }
        fresh: dict[str, Any] = {"slots": {}} if fresh_session else {}
        return {
            **fresh,
            "recent_products": [c["id"] for c in recalled],
            "recent_slots": [{k: v for k, v in c.items() if k != "recent"} for c in booking],
            "follow_up": False,
            "catalog_lang": catalog,
            "shop_terms": {
                k: str(v) for k, v in (rules or {}).items() if k in SHOP_OWNED_RULES and v
            },
            "smalltalk_shortcut": False,
            "kb_query": None,
            "search_notes": [],
            "duplicate": None,
            "human_mode": mode == "human" or shop_paused or channel_paused,
            "customer_message_id": str(message.id),
            "voice_failed": False,
            "photos": [],
            "photo_outcome": None,
            "photo_reply": False,
            "send_failed": False,
            "paused": None,
            "context": [*recalled, *booking, *placed],
            "tool_hops": 0,
            "retries": 0,
            "check_ok": False,
            "check_errors": [],
            "usage": [],
            "reply": None,
            "flagged": False,
            "started_at": time.time(),
            "trace": [
                {
                    "node": "ingest",
                    "mode": mode,
                    "shop_paused": shop_paused,
                    "channel_paused": channel_paused,
                }
            ],
        }

    async def repeated(self, session: AsyncSession, message: Message) -> str | None:
        stored = message.trace or {}
        delivery = stored.get("delivery")
        if delivery == "sending":
            return "uncertain"
        if delivery == "sent":
            return "sent"
        if delivery in ("done", "uncertain") or stored.get("manager_takeover"):
            return "done"
        recorded = await session.scalar(
            select(Message.id)
            .where(
                Message.conversation_id == message.conversation_id,
                Message.role == "bot",
                Message.created_at > message.created_at,
            )
            .limit(1)
        )
        if recorded:
            return "done"
        return "sent" if stored.get("answered") else None

    async def reserve_delivery(self, state: ChatState) -> None:
        async with tenant_session(self.tenant(state)) as session:
            message = await session.scalar(
                select(Message)
                .where(Message.id == uuid.UUID(state["customer_message_id"]))
                .with_for_update()
            )
            if message is None or (message.trace or {}).get("delivery"):
                raise RuntimeError("не удалось зарезервировать отправку ответа")
            message.trace = {**(message.trace or {}), "delivery": "sending"}

    async def mark_answered(self, state: ChatState) -> None:
        message_id = state.get("customer_message_id")
        if not message_id:
            return
        async with tenant_session(self.tenant(state)) as session:
            await session.execute(
                update(Message)
                .where(Message.id == uuid.UUID(message_id))
                .values(
                    trace={
                        "answered": True,
                        "delivery": "sent",
                        "sent_at": datetime.now(UTC).isoformat(),
                        "reply": state["reply"],
                        "send": state["trace"][-1],
                    }
                )
            )

    async def voice_hints(self, state: ChatState) -> str | None:
        limit = get_settings().voice_hotwords_max_chars
        if limit <= 0:
            return None
        async with tenant_session(self.tenant(state)) as session:
            return await catalog_hotwords(session, limit) or None

    async def recognize(
        self, state: ChatState, item: dict[str, Any], hints: str | None = None
    ) -> dict[str, Any]:
        channels, channel_id = self.deps.channels, state.get("channel_id")
        if channels is None or not channel_id:
            return {**item, "error": "канал недоступен"}
        try:
            audio = await channels.download(uuid.UUID(channel_id), Media.model_validate(item))
            result = await self.deps.ml.transcribe(audio, item.get("mime_type"), hints)
        except (ChannelError, MLError) as exc:
            log.warning("agent.transcribe_failed", channel_id=channel_id, error=str(exc))
            return {**item, "error": str(exc)}
        return {
            **item,
            "transcript": result.text.strip(),
            "language": result.language,
            "language_probability": result.language_probability,
            "duration": result.duration,
            "asr_model": result.model,
        }

    async def transcribe(self, state: ChatState) -> dict[str, Any]:
        hints = await self.voice_hints(state)
        items = [
            await self.recognize(state, item, hints) if item.get("kind") != "image" else item
            for item in state.get("media", [])
        ]
        spoken = [i["transcript"] for i in items if i.get("transcript")]
        last = next(m for m in reversed(state["messages"]) if isinstance(m, HumanMessage))
        typed = str(last.content)
        heard = "\n".join(part for part in (typed, *spoken) if part)
        photos = any(item.get("kind") == "image" for item in items)
        failed = not spoken
        async with tenant_session(self.tenant(state)) as session:
            await session.execute(
                update(Message)
                .where(Message.id == uuid.UUID(state["customer_message_id"]))
                .values(content=heard or None, media={"items": items})
            )
        return {
            "messages": [
                HumanMessage(
                    id=last.id,
                    content=heard or ("" if photos else VOICE_PLACEHOLDER),
                    additional_kwargs=last.additional_kwargs,
                )
            ],
            "voice_failed": failed,
            "trace": step(
                state,
                "transcribe",
                recognized=len(spoken),
                total=sum(i.get("kind") != "image" for i in items),
                languages=[i.get("language") for i in items if i.get("kind") != "image"],
                hinted=hints is not None,
                failed=failed,
            ),
        }

    async def receive_photo(
        self, state: ChatState, item: dict[str, Any], index: int
    ) -> dict[str, Any]:
        channels, channel_id, storage = (
            self.deps.channels,
            state.get("channel_id"),
            self.deps.storage,
        )
        if item.get("photo_id"):
            return item
        if storage is None or channels is None or not channel_id:
            return {**item, "error": "photo_unavailable"}
        conversation_id = uuid.UUID(state["conversation_id"])
        async with tenant_session(self.tenant(state)) as session:
            if await too_many_photos(session, conversation_id):
                return {**item, "error": "photo_limit"}
        try:
            data = await channels.download(uuid.UUID(channel_id), Media.model_validate(item))
            photo_id = photo_id_for(state["customer_message_id"], index)
            saved = await save_photo(storage, self.tenant(state), photo_id, data, conversation_id)
        except (ChannelError, ImageRejectedError, PhotoError) as exc:
            log.warning("agent.photo_failed", channel_id=channel_id, error=str(exc))
            return {**item, "error": str(exc)}
        return {**item, **saved}

    async def receive_photos(self, state: ChatState) -> dict[str, Any]:
        """Без модели: фото нужно сотруднику и тогда, когда бот молчит."""
        items = [
            await self.receive_photo(state, item, index) if item.get("kind") == "image" else item
            for index, item in enumerate(state.get("media", []))
        ]
        async with tenant_session(self.tenant(state)) as session:
            await attach_photos(session, uuid.UUID(state["conversation_id"]), items)
            await self.keep_media(session, state, items)
        photos = [i for i in items if i.get("kind") == "image"]
        return {
            "media": items,
            "messages": [self.photo_message(state, photos)],
            "trace": step(
                state,
                "receive_photos",
                total=len(photos),
                saved=sum(bool(i.get("photo_id")) for i in photos),
            ),
        }

    async def keep_media(
        self, session: AsyncSession, state: ChatState, items: list[dict[str, Any]]
    ) -> None:
        await session.execute(
            update(Message)
            .where(Message.id == uuid.UUID(state["customer_message_id"]))
            .values(media={"items": items})
        )

    def photo_message(self, state: ChatState, photos: list[dict[str, Any]]) -> HumanMessage:
        last = next(m for m in reversed(state["messages"]) if isinstance(m, HumanMessage))
        return HumanMessage(
            id=last.id,
            content=last.content,
            additional_kwargs={
                **last.additional_kwargs,
                "photos": [photo_label(p) for p in photos],
            },
        )

    async def describe(
        self, state: ChatState, photos: list[dict[str, Any]], usage: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        llm, storage, settings = self.deps.llm, self.deps.storage, get_settings()
        if llm is None or storage is None or not photos:
            return []
        try:
            images = [
                ImagePart(await read_photo(storage, self.tenant(state), uuid.UUID(p["photo_id"])))
                for p in photos
            ]
            response, entry = await call_llm(
                llm,
                "look",
                settings.llm_model_vision,
                look_messages(images, last_human(state)),
                schema=PhotoLook,
                thinking=settings.llm_thinking_vision or None,
            )
        except (LLMError, PhotoError) as exc:
            log.warning("agent.look_failed", error=str(exc))
            return []
        usage.append(entry)
        if not isinstance(response.parsed, PhotoLook):
            return []
        return [
            {**photo, **described(item)}
            for photo, item in zip(photos, response.parsed.photos, strict=False)
        ]

    async def look(self, state: ChatState) -> dict[str, Any]:
        items, caption = list(state.get("media", [])), last_human(state)
        saved = [i for i in items if i.get("kind") == "image" and i.get("photo_id")]
        usage = list(state.get("usage", []))
        photos = await self.describe(state, saved[:MAX_LOOK], usage)
        outcome = outcome_of(photos, caption)
        seen = {p["photo_id"]: p for p in photos}
        items = [seen.get(str(i.get("photo_id")), i) for i in items]
        async with tenant_session(self.tenant(state)) as session:
            await self.keep_media(session, state, items)
        return {
            "media": items,
            "photos": photos,
            "photo_outcome": outcome,
            "photo_reply": outcome == "receipt"
            or (outcome != "product" and says_nothing_more(caption)),
            "messages": [self.photo_message(state, [i for i in items if i.get("kind") == "image"])],
            "usage": usage,
            "trace": step(
                state,
                "look",
                outcome=outcome,
                photos=[{"shot": p["shot"], "title": p.get("title")} for p in photos],
            ),
        }

    async def photo_reply(self, state: ChatState) -> dict[str, Any]:
        """Ответ без модели: чек она не должна ни подтвердить, ни опровергнуть."""
        outcome = str(state.get("photo_outcome"))
        lang = detect_lang(last_human(state)) or state.get("lang") or "ru"
        human_mode = bool(state.get("human_mode"))
        if outcome == "receipt":
            await self.toolbox(state).handoff("покупатель прислал чек об оплате, проверьте её")
            human_mode = True
        return {
            "messages": [AIMessage(REPLIES[outcome]["kk" if lang == "kk" else "ru"])],
            "human_mode": human_mode,
            "intent": None,
            "lang": lang,
            "trace": step(state, "photo_reply", outcome=outcome),
        }

    async def guard_in(self, state: ChatState) -> dict[str, Any]:
        text = last_human(state)
        flagged = is_injection(text) or len(text) > MAX_INPUT_CHARS
        return {
            "flagged": flagged,
            "trace": step(
                state, "guard_in", human_mode=bool(state.get("human_mode")), flagged=flagged
            ),
        }

    async def bot_replies_last_hour(self, session: AsyncSession, state: ChatState) -> int:
        customer = (
            select(Conversation.customer_id)
            .where(Conversation.id == uuid.UUID(state["conversation_id"]))
            .scalar_subquery()
        )
        count = await session.scalar(
            select(func.count(Message.id))
            .join(Conversation, Conversation.id == Message.conversation_id)
            .where(
                Conversation.customer_id == customer,
                Message.role == "bot",
                Message.created_at >= func.now() - timedelta(hours=1),
            )
        )
        return int(count or 0)

    async def pause_reason(self, state: ChatState) -> str | None:
        async with tenant_session(self.tenant(state)) as session:
            previous = await session.scalar(
                select(Message.trace["bot_handoff"].as_string()).where(
                    Message.id == uuid.UUID(state["customer_message_id"])
                )
            )
            if isinstance(previous, str) and previous in PAUSE_REASONS:
                return previous
            balance = await get_balance(session)
            if balance <= 0 or balance < await estimated_reply_price(session):
                return "no_balance"
            replies = await self.bot_replies_last_hour(session, state)
        return "rate_limit" if replies >= get_settings().bot_replies_per_hour else None

    async def show_typing(self, state: ChatState) -> None:
        typing = getattr(self.deps.channels, "typing", None)
        channel_id, customer = state.get("channel_id"), state.get("customer_external_id")
        if typing is None or not channel_id or not customer:
            return
        shown = typing(uuid.UUID(channel_id), customer, state.get("external_id"))
        task = asyncio.ensure_future(shown)
        self.background.add(task)
        task.add_done_callback(self.background.discard)

    async def gate(self, state: ChatState) -> dict[str, Any]:
        reason = await self.pause_reason(state)
        if reason is None:
            await self.show_typing(state)
            return {"paused": None, "trace": step(state, "gate", ok=True)}
        await self.toolbox(state).handoff(PAUSE_REASONS[reason], paused_reason=reason)
        lang = detect_lang(last_human(state)) or "ru"
        return {
            "messages": [AIMessage(PAUSE_REPLY["kk" if lang == "kk" else "ru"])],
            "paused": reason,
            "human_mode": True,
            "intent": None,
            "lang": lang,
            "trace": step(state, "gate", ok=False, reason=reason),
        }

    async def understand(self, state: ChatState) -> dict[str, Any]:
        text = last_human(state)[:MAX_INPUT_CHARS]
        usage = list(state.get("usage", []))
        source = "llm"
        photos = [p for p in state.get("photos", []) if p.get("shot") == "product"]
        on_photo = "; ".join(dict.fromkeys(photo_label(p) for p in photos))
        if photos and says_nothing_more(text):
            result = heuristic(text).model_copy(
                update={
                    "lang": detect_lang(text) or state.get("lang") or "ru",
                    "intent": "product",
                    "search_query": photos[0]["search_query"],
                }
            )
            source = "photo"
        elif state.get("flagged"):
            result = heuristic(text).model_copy(update={"intent": "offtopic"})
            source = "guard"
        elif not state.get("media") and SMALLTALK_SHORTCUT.fullmatch(text.strip()):
            result, source = heuristic(text), "shortcut"
        elif self.deps.llm is None:
            result, source = heuristic(text), "heuristic"
        else:
            settings = get_settings()
            try:
                response, entry = await call_llm(
                    self.deps.llm,
                    "understand",
                    settings.llm_model_router,
                    router_messages(
                        state.get("messages", []),
                        text,
                        page_title(state),
                        on_photo,
                        search_lang=self.search_lang(state, text),
                    ),
                    schema=Understanding,
                    thinking=settings.llm_thinking_router or None,
                )
                usage.append(entry)
                if not isinstance(response.parsed, Understanding):
                    raise LLMError("understand: нет structured output")
                result = response.parsed
                if lang := question_lang(text):
                    result = result.model_copy(update={"lang": lang})
            except LLMError as exc:
                log.warning("agent.understand_failed", error=str(exc))
                result, source = heuristic(text), "heuristic"
        if photos and source == "heuristic":
            result = result.model_copy(update={"search_query": photos[0]["search_query"]})
        slots = merge_slots(state.get("slots"), result.slots)
        cheaper = result.intent == "product" and bool(CHEAPER.search(text))
        asked = " ".join(x for x in (text, result.kb_query, result.search_query) if x)
        terms = shop_terms(state.get("shop_terms") or {}, asked)
        return {
            "context": merge_context(list(state.get("context", [])), terms),
            "lang": result.lang,
            "intent": result.intent,
            "complexity": result.complexity,
            "slots": slots,
            "search_query": (result.search_query or text)
            if source in ("llm", "photo") or photos
            else page_search_query(result.search_query or text, text, page_title(state)),
            "kb_query": result.kb_query if result.intent in ("product", "order") else None,
            "follow_up": result.follow_up,
            "cheaper": cheaper,
            "smalltalk_shortcut": source == "shortcut",
            "usage": usage,
            "trace": step(
                state,
                "understand",
                source=source,
                lang=result.lang,
                intent=result.intent,
                complexity=result.complexity,
                follow_up=result.follow_up,
                cheaper=cheaper,
                kb_query=result.kb_query,
                slots=slots,
                terms=[item["source"] for item in terms],
            ),
        }

    def search_lang(self, state: ChatState, text: str) -> str | None:
        """Язык каталога, если покупатель пишет на другом: иначе поиск почти ничего не находит."""
        catalog = state.get("catalog_lang")
        return catalog if catalog and detect_lang(text) not in (None, catalog) else None

    def toolbox(self, state: ChatState) -> ToolBox:
        customer_message_id = state.get("customer_message_id")
        return ToolBox(
            tenant_id=self.tenant(state),
            conversation_id=uuid.UUID(state["conversation_id"]),
            ml=self.deps.ml,
            queue=self.deps.queue,
            sandbox=bool(state.get("sandbox")),
            lang=state.get("lang"),
            customer_message_id=uuid.UUID(customer_message_id) if customer_message_id else None,
        )

    async def retrieve(self, state: ChatState) -> dict[str, Any]:
        box, slots = self.toolbox(state), state.get("slots", {})
        context = list(state.get("context", []))
        if slots.get("sku"):
            context = merge_context(context, (await box.get_product(str(slots["sku"]))).context)
        query = state.get("search_query") or last_human(state)
        photos = state.get("photos", [])
        for code in dict.fromkeys(p["sku"] for p in photos if p.get("sku")):
            context = merge_context(context, (await box.get_product(code)).context)
        budget = slots.get("budget_max")
        shown = cheapest_shown(state.get("messages", []), context) if state.get("cheaper") else None
        if shown:
            budget = min(budget or shown["price"], shown["price"] - 1)
        found = await box.search_products(query, budget_max=budget)
        if shown:
            fitting = [c for c in found.context if priced(c) and c["price"] < shown["price"]]
            found = ToolOutcome({}, fitting, notes=[cheaper_note(shown, fitting)])
        context = merge_context(context, found.context)
        products = [p for p in photos if p.get("shot") == "product"]
        for photo in products[1:]:
            more = await box.search_products(photo["search_query"])
            context = merge_context(context, more.context)
        skus = [c.get("sku") for c in context if c["type"] == "product"]
        return {
            "context": context,
            "search_notes": found.notes,
            "photos": [self.match_photo(p, context) for p in photos],
            "trace": step(
                state,
                "retrieve",
                query=query,
                budget_max=budget,
                found=skus,
                relaxed=found.notes,
            ),
        }

    def match_photo(self, photo: dict[str, Any], context: list[dict[str, Any]]) -> dict[str, Any]:
        same = next(
            (c["name"] for c in context if c["type"] == "product" and is_exact(photo, c)), None
        )
        return {**photo, "exact": same}

    async def kb(self, state: ChatState) -> dict[str, Any]:
        query = state.get("kb_query") or state.get("search_query") or last_human(state)
        found = await self.toolbox(state).search_kb(query)
        context = merge_context(list(state.get("context", [])), found.context)
        sources = [c["source"] for c in found.context]
        return {"context": context, "trace": step(state, "kb", query=query, found=sources)}

    async def order(self, state: ChatState) -> dict[str, Any]:
        slots = state.get("slots", {})
        context = list(state.get("context", []))
        box = self.toolbox(state)
        notes: list[str] = []
        if slots.get("sku"):
            context = merge_context(context, (await box.get_product(str(slots["sku"]))).context)
        query = None if state.get("follow_up") else state.get("search_query")
        if query:
            found = await box.search_products(query, budget_max=slots.get("budget_max"))
            context, notes = merge_context(context, found.context), found.notes
        return {
            "context": context,
            "search_notes": notes,
            "trace": step(
                state,
                "order",
                sku=slots.get("sku"),
                delivery_time=slots.get("delivery_time"),
                query=query,
                found=[c.get("sku") for c in context if c["type"] == "product"],
            ),
        }

    async def handoff(self, state: ChatState) -> dict[str, Any]:
        await self.toolbox(state).handoff("покупатель попросил менеджера")
        return {"human_mode": True, "trace": step(state, "handoff", reason="intent=human")}

    def notes(self, state: ChatState, retry: bool, *, booking: bool = False) -> list[str]:
        notes = []
        intent, context = state.get("intent"), state.get("context", [])
        if state.get("flagged") or intent == "offtopic":
            notes.append(
                "Вопрос не о магазине. Вежливо откажи одной фразой и предложи помочь с выбором"
                " товара или заказом."
            )
        if state.get("voice_failed"):
            notes.append(
                "Голосовое сообщение покупателя не удалось разобрать:"
                " вежливо попроси написать текстом или записать ещё раз."
            )
        images = sum(i.get("kind") == "image" for i in state.get("media", []))
        notes += photo_notes(
            state.get("photo_outcome"), state.get("photos", []), extra=images - MAX_LOOK
        )
        if state.get("human_mode"):
            notes.append("Диалог передан менеджеру: скажи, что менеджер скоро подключится.")
        nothing_cheaper = state.get("cheaper") and state.get("search_notes")
        if intent == "product" and not self.found_new(state) and not nothing_cheaper:
            if any(c.get("recent") for c in context):
                notes.append(
                    "По этому сообщению в каталоге ничего нового не нашлось. Если покупатель"
                    " спрашивает про уже обсуждённые товары, отвечай по ним; иначе не выдумывай"
                    " товары: предложи уточнить запрос или позвать менеджера."
                )
            else:
                notes.append(
                    "В каталоге ничего не нашлось. Не выдумывай товары: предложи уточнить запрос"
                    " или позвать менеджера."
                )
        asked_kb = intent == "policy" or bool(state.get("kb_query"))
        if asked_kb and not any(c["type"] == "kb" for c in context):
            notes.append(
                "В базе знаний нет ответа на вопрос об условиях магазина. Если его нет и"
                " в правилах магазина, не выдумывай: предложи уточнить у менеджера."
                + (
                    " Если покупатель хочет записаться или спрашивает свободное время, база знаний"
                    " не нужна: вызови find_slots."
                    if booking
                    else ""
                )
            )
        notes += state.get("search_notes", [])
        if note := missing_price_note(last_human(state), context):
            notes.append(note)
        if any(c.get("weak") for c in context):
            notes.append(
                "Товары с пометкой [?] поиск нашёл с низкой уверенностью: сверь название и"
                " описание с запросом. Если это не то, что просили, так и скажи и предложи их"
                " как альтернативу."
            )
        if catalog := self.search_lang(state, last_human(state)):
            notes.append(
                f"Каталог и база знаний на {SEARCH_LANG.get(catalog, catalog)} языке: запросы"
                " к search_products и search_kb пиши на нём."
            )
        if state.get("tool_hops", 0) >= MAX_TOOL_HOPS:
            notes.append("Инструменты больше недоступны: ответь по уже найденным данным.")
        if retry:
            notes.append(
                "Прошлый вариант ответа не прошёл проверку: "
                + "; ".join(state.get("check_errors", []))
                + ". Перепиши ответ: цены, артикулы, остатки, телефоны и ссылки бери только"
                " из данных выше, отвечай на языке покупателя."
            )
        return notes

    async def respond(self, state: ChatState) -> dict[str, Any]:
        lang = state.get("lang", "ru")
        retry = bool(state.get("check_errors")) and state.get("retries", 0) < MAX_RETRIES
        retries = state.get("retries", 0) + (1 if retry else 0)
        if self.deps.llm is None:
            return {
                "messages": [AIMessage(FALLBACK.get(lang, FALLBACK["ru"]))],
                "retries": retries,
                "trace": step(state, "respond", source="no_llm"),
            }
        async with tenant_session(self.tenant(state)) as session:
            profile = await load_profile(session, self.tenant(state))
        history = state.get("messages", [])
        model, thinking = pick_model_and_thinking(get_settings(), state.get("complexity"), history)
        hops = state.get("tool_hops", 0)
        prompt = build_messages(
            profile,
            history,
            lang=lang,
            intent=state.get("intent"),
            slots=state.get("slots"),
            context=state.get("context", []),
            notes=self.notes(state, retry, booking=profile.booking),
        )
        usage = list(state.get("usage", []))
        try:
            response, entry = await call_llm(
                self.deps.llm,
                "respond",
                model,
                prompt,
                tools=tools_for(profile)
                if hops < MAX_TOOL_HOPS and not state.get("smalltalk_shortcut")
                else None,
                thinking=thinking,
            )
        except LLMError as exc:
            log.warning("agent.respond_failed", error=str(exc))
            return {
                "messages": [AIMessage("")],
                "retries": retries,
                "trace": step(state, "respond", model=model, error=str(exc)),
            }
        usage.append(entry)
        message = ai_message(response)
        return {
            "messages": [message],
            "retries": retries,
            "usage": usage,
            "trace": step(
                state,
                "respond",
                model=model,
                retry=retry,
                profile_version=profile.version,
                tool_calls=[c["name"] for c in message.tool_calls],
            ),
        }

    async def tools(self, state: ChatState) -> dict[str, Any]:
        last = state["messages"][-1]
        box = self.toolbox(state)
        context = list(state.get("context", []))
        human_mode = bool(state.get("human_mode"))
        replies, calls = [], []
        for call in getattr(last, "tool_calls", []):
            outcome = await box.run(ToolCall(call["name"], dict(call["args"])))
            replies.append(tool_message(call["id"], call["name"], outcome.result))
            context = merge_context(context, outcome.context)
            human_mode = human_mode or outcome.human_mode
            calls.append(
                {"name": call["name"], "args": call["args"], "ok": "error" not in outcome.result}
            )
        hops = state.get("tool_hops", 0) + 1
        return {
            "messages": replies,
            "context": context,
            "human_mode": human_mode,
            "tool_hops": hops,
            "trace": step(state, "tools", hop=hops, calls=calls),
        }

    async def guard_out(self, state: ChatState) -> dict[str, Any]:
        last = state["messages"][-1]
        reply = str(last.content or "") if isinstance(last, AIMessage) else ""
        async with tenant_session(self.tenant(state)) as session:
            profile = await load_profile(session, self.tenant(state))
        photos = state.get("photos", [])
        result = check_reply(
            reply,
            state.get("context", []),
            profile,
            last_human(state),
            state.get("slots", {}),
            lang=state.get("lang"),
            earlier=self.earlier(state),
        )
        result.errors.extend(photo_errors(reply, photos))
        trace = step(
            state,
            "guard_out",
            ok=result.ok,
            amounts=result.amounts,
            skus=result.skus,
            errors=result.errors,
        )
        if result.ok:
            if state.get("human_mode") or not promises_manager(reply):
                return {"check_ok": True, "check_errors": [], "trace": trace}
            await self.toolbox(state).handoff("бот пообещал уточнить у менеджера")
            trace = [*trace[:-1], {**trace[-1], "promised_manager": True}]
            return {"check_ok": True, "check_errors": [], "human_mode": True, "trace": trace}
        update: dict[str, Any] = {"check_ok": False, "check_errors": result.errors, "trace": trace}
        if last.id:
            update["messages"] = [RemoveMessage(id=last.id)]
        return update

    def earlier(self, state: ChatState) -> list[str]:
        messages = state.get("messages", [])
        asked = [
            str(m.content)
            for m in messages[session_start(messages) :]
            if isinstance(m, HumanMessage)
        ]
        return asked[:-1][-EARLIER_MESSAGES:]

    async def fallback(self, state: ChatState) -> dict[str, Any]:
        lang = state.get("lang", "ru")
        await self.toolbox(state).handoff("ответ не прошёл проверку цен")
        return {
            "messages": [AIMessage(FALLBACK.get(lang, FALLBACK["ru"]))],
            "human_mode": True,
            "trace": step(state, "fallback", errors=state.get("check_errors", [])),
        }

    def named(self, state: ChatState, reply: str) -> list[str]:
        limit = WEB_CARDS if state.get("channel") == "web" else MAX_CARDS
        return mentioned_products(reply, state.get("context", []), limit)

    async def own_photo(self, storage: Storage, product: Product) -> bytes | None:
        return await load_photo(storage, product.photo_key) if product.photo_key else None

    async def cards(self, state: ChatState, reply: str) -> list[ProductCard]:
        ids = self.named(state, reply)
        if not ids:
            return []
        async with tenant_session(self.tenant(state)) as session:
            rows = await session.scalars(
                select(Product).where(
                    Product.id.in_([uuid.UUID(i) for i in ids]), Product.is_active
                )
            )
            products = {str(p.id): p for p in rows}
        web, storage = state.get("channel") == "web", self.deps.storage
        found = [products[i] for i in ids if i in products]
        photos: list[bytes | None] = [None] * len(found)
        if storage is not None and not web:
            photos = await asyncio.gather(*(self.own_photo(storage, p) for p in found))
        cards = []
        for p, photo in zip(found, photos, strict=True):
            card = product_card(
                name=p.name, sku=p.sku, price=p.price, images=p.images, lang=state.get("lang")
            )
            changes: dict[str, Any] = {"photo": photo} if photo else {}
            if web:
                changes = {"product_id": p.id, "price": p.price, "stock": p.stock}
                if p.photo_key:
                    changes["image_url"] = f"products/{p.id}/photo?v={photo_version(p.photo_key)}"
            cards.append(card.model_copy(update=changes))
        return cards

    async def send(self, state: ChatState) -> dict[str, Any]:
        reply = str(state["messages"][-1].content)
        channels, channel_id = self.deps.channels, state.get("channel_id")
        customer = state.get("customer_external_id")
        if state.get("sandbox") or channels is None or not channel_id or not customer:
            products = self.named(state, reply)
            return {
                "reply": reply,
                "trace": step(state, "send", delivered=False, products=products),
            }
        message = OutgoingMessage(text=reply, cards=await self.cards(state, reply))
        await self.reserve_delivery(state)
        try:
            async with tenant_session(self.tenant(state)) as session:
                mode = await session.scalar(
                    select(Conversation.mode)
                    .where(Conversation.id == uuid.UUID(state["conversation_id"]))
                    .with_for_update(key_share=True)
                )
                incoming = await session.get(Message, uuid.UUID(state["customer_message_id"]))
                stored = (incoming.trace or {}) if incoming is not None else {}
                if stored.get("manager_takeover") or (
                    mode == "human" and not state.get("human_mode")
                ):
                    if incoming is not None:
                        incoming.trace = {**stored, "delivery": "done"}
                    return {
                        "reply": None,
                        "human_mode": mode == "human",
                        "messages": [RemoveMessage(id=state["messages"][-1].id or "")],
                        "trace": step(state, "send", delivered=False, reason="manager_takeover"),
                    }
                await channels.send(uuid.UUID(channel_id), customer, message)
        except ChannelError as exc:
            log.warning("agent.send_failed", channel_id=channel_id, error=str(exc))
            trace = step(state, "send", delivered=False, error=str(exc))
            return {"reply": reply, "send_failed": True, "trace": trace}
        trace = step(
            state,
            "send",
            delivered=True,
            cards=len(message.cards),
            products=self.named(state, reply),
        )
        await self.mark_answered({**state, "reply": reply, "trace": trace})
        return {"reply": reply, "trace": trace}

    def found_new(self, state: ChatState) -> bool:
        return any(
            c["type"] in ("product", "slot", "appointment")
            and not c.get("recent")
            and not c.get("weak")
            for c in state.get("context", [])
        )

    def remembered(self, state: ChatState) -> list[str]:
        reply = state.get("reply") or ""
        products = [c for c in state.get("context", []) if c["type"] == "product"]
        picked = mentioned_products(reply, products, limit=None)
        if not picked and state.get("intent") == "product":
            picked = [c["id"] for c in products if not c.get("recent")][:FOLLOW_UP_PICK]
        previous = state.get("recent_products", [])
        return list(dict.fromkeys([*picked, *previous]))[:MAX_RECENT]

    def unanswered(self, state: ChatState) -> bool:
        if state.get("paused"):
            return False
        if any(t["node"] in ("fallback",) for t in state.get("trace", [])):
            return True
        if any(t.get("source") == "no_llm" for t in state.get("trace", [])):
            return True
        context = state.get("context", [])
        found = self.found_new(state) or any(c["type"] == "kb" for c in context)
        if (state.get("follow_up") or state.get("cheaper")) and any(
            c.get("recent") for c in context
        ):
            found = True
        if state.get("kb_query") and not any(c["type"] == "kb" for c in context):
            return True
        guessed = (
            NO_TERMS in error
            for t in state.get("trace", [])
            if t["node"] == "guard_out"
            for error in t.get("errors", [])
        )
        if any(guessed):
            return True
        if any(t.get("promised_manager") for t in state.get("trace", [])):
            return True
        return state.get("intent") in ("product", "policy") and not found

    def billable(self, state: ChatState) -> bool:
        skip = state.get("sandbox") or state.get("send_failed")
        return bool(state.get("usage")) and not skip

    async def meter(
        self, state: ChatState, *, delivered_at: datetime | None = None
    ) -> dict[str, Any]:
        usage = state.get("usage", [])
        unanswered = self.unanswered(state)
        trace = step(state, "meter", unanswered=unanswered, sandbox=bool(state.get("sandbox")))
        replies = [u for u in usage if u["node"] == "respond"]
        ended_at = delivered_at.timestamp() if delivered_at else time.time()
        latency = round((ended_at - state.get("started_at", ended_at)) * 1000)
        conversation_id = uuid.UUID(state["conversation_id"])
        reply = state.get("reply")
        model = replies[-1]["model"] if replies else None
        alert: str | None = None
        async with tenant_session(self.tenant(state)) as session:
            cost = await reply_cost(session, usage)
            message = Message(
                tenant_id=self.tenant(state),
                conversation_id=conversation_id,
                role="bot",
                content=reply,
                model=model,
                tokens_in=sum(u["tokens_in"] for u in usage),
                tokens_out=sum(u["tokens_out"] for u in usage),
                cached_tokens=sum(u["cached_tokens"] for u in usage),
                cost_usd=cost,
                latency_ms=latency,
                trace={
                    "lang": state.get("lang"),
                    "intent": state.get("intent"),
                    "steps": trace,
                    "llm_calls": usage,
                },
            )
            if delivered_at is not None:
                message.created_at = delivered_at
            session.add(message)
            await session.flush()
            if self.billable(state):
                charge = await charge_reply(
                    session, self.tenant(state), message.id, usage, model, cost
                )
                charged = {
                    "price_kzt": charge.price_kzt,
                    "charged_kzt": charge.charged_kzt,
                    "balance_kzt": charge.balance_after,
                }
                trace = [*trace[:-1], {**trace[-1], "charge": charged}]
                message.trace = {**(message.trace or {}), "steps": trace}
                alert = await balance_alert(session, self.tenant(state), charge)
            await session.execute(
                update(Conversation)
                .where(Conversation.id == conversation_id)
                .values(
                    last_message_at=func.greatest(Conversation.last_message_at, delivered_at)
                    if delivered_at is not None
                    else func.now()
                )
            )
            if customer_id := state.get("customer_message_id"):
                await session.execute(
                    update(Message)
                    .where(
                        Message.id == uuid.UUID(customer_id), Message.trace["delivery"].is_not(None)
                    )
                    .values(trace={"delivery": "done", "answered": not state.get("send_failed")})
                )
            if unanswered:
                question = Unanswered(
                    tenant_id=self.tenant(state),
                    conversation_id=conversation_id,
                    question=asked(state),
                    answer=reply,
                )
                session.add(question)
                if not state.get("sandbox"):
                    await note_unanswered(session, question)
        if not state.get("sandbox"):
            await poke(state["tenant_id"])
        if alert:
            await self.deps.queue.enqueue(NOTIFY_OWNER, state["tenant_id"], alert)
        return {
            "trace": trace,
            "recent_products": self.remembered(state),
            "recent_slots": remembered_slots(state),
        }
