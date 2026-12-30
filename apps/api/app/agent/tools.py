import uuid
from dataclasses import dataclass, replace
from datetime import timedelta
from typing import Any

import structlog
from pydantic import ValidationError
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.args import ARGS, MAX_QTY, explain
from app.agent.booking import BookingTools
from app.agent.items import DETAILS_LIMIT as DETAILS_LIMIT
from app.agent.items import ToolOutcome as ToolOutcome
from app.agent.items import clip as clip
from app.agent.items import product_details as product_details
from app.agent.items import product_item as product_item
from app.agent.prompt import money
from app.auth.identity import normalize_phone
from app.catalog.normalize import name_hash, sku_norm
from app.chains.events import emit
from app.chains.waits import add_wait, waits_enabled
from app.core.poke import poke
from app.core.queue import Queue
from app.db.session import tenant_session
from app.integrations.events import enqueue_leads
from app.llm import Tool, ToolCall
from app.models import Conversation, Lead, Message, Product
from app.search import ProductFilters, search_kb, search_products
from app.search.types import KbHit, ProductHit, SearchML

log = structlog.get_logger()

NOTIFY = "notify_manager"
REPEAT_WINDOW = timedelta(minutes=30)
OPEN_LEAD = ("new", "in_progress")
TOOL_FAILED = (
    "инструмент временно недоступен: ответь по уже найденным данным или предложи позвать менеджера"
)

TOOLS = [
    Tool(
        "search_products",
        "Поиск товаров в каталоге магазина. Возвращает до 5 товаров с актуальной ценой и остатком.",
        {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "что ищет покупатель"},
                "budget_max": {"type": "integer", "description": "максимальная цена в тенге"},
                "in_stock": {"type": "boolean", "description": "только в наличии"},
                "category": {"type": "string"},
            },
            "required": ["query"],
        },
    ),
    Tool(
        "get_product",
        "Товар по артикулу: цена, остаток, описание.",
        {
            "type": "object",
            "properties": {"sku": {"type": "string"}},
            "required": ["sku"],
        },
    ),
    Tool(
        "search_kb",
        "Поиск в базе знаний магазина: доставка, оплата, возврат, адрес, график.",
        {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
    ),
    Tool(
        "create_lead",
        "Оформить заявку на заказ, когда покупатель выбрал товары и оставил телефон."
        " Менеджер получит уведомление.",
        {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "sku": {
                                "type": "string",
                                "description": "артикул; если его нет — точное название",
                            },
                            "qty": {"type": "integer", "minimum": 1},
                        },
                        "required": ["sku"],
                    },
                },
                "contact_name": {"type": "string"},
                "contact_phone": {"type": "string"},
                "address": {"type": "string"},
                "delivery_time": {"type": "string"},
                "comment": {"type": "string"},
            },
            "required": ["items", "contact_phone"],
        },
    ),
    Tool(
        "handoff",
        "Передать диалог живому менеджеру: покупатель просит человека, жалоба,"
        " или ты не можешь помочь.",
        {
            "type": "object",
            "properties": {"reason": {"type": "string"}},
            "required": ["reason"],
        },
    ),
]


WAIT_TOOL = Tool(
    "notify_when_available",
    "Записать покупателя в лист ожидания: товара нет в наличии (остаток 0), а покупатель"
    " просит сообщить, когда он появится. Магазин напишет ему сам.",
    {
        "type": "object",
        "properties": {
            "sku": {"type": "string", "description": "артикул; если его нет — точное название"}
        },
        "required": ["sku"],
    },
)


def kb_item(hit: KbHit) -> dict[str, Any]:
    return {
        "type": "kb",
        "id": str(hit.id),
        "source": hit.source,
        "title": hit.title,
        "text": hit.text,
    }


def _basket(items: list[Any]) -> set[tuple[str | None, int]]:
    return {(sku_norm(str(i.get("sku") or "")), int(i.get("qty") or 1)) for i in items}


def merge_context(
    context: list[dict[str, Any]], items: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    merged = list(context)
    index = {(c.get("type"), c.get("id")): i for i, c in enumerate(merged)}
    for item in items:
        key = (item.get("type"), item.get("id"))
        if key not in index:
            index[key] = len(merged)
            merged.append(item)
        elif merged[index[key]].get("recent") and not item.get("recent"):
            merged[index[key]] = item
    return merged


def _public(item: dict[str, Any]) -> dict[str, Any]:
    return {
        k: v
        for k, v in item.items()
        if k not in ("type", "id", "sku_norm")
        and (k not in ("sku", "category") or (isinstance(v, str) and v.strip()))
    }


MAX_ALTERNATIVES = 3


def relaxations(filters: ProductFilters) -> list[tuple[ProductFilters, str]]:
    steps: list[tuple[ProductFilters, str]] = []
    current = filters
    if current.category:
        current = replace(current, category=None)
        steps.append(
            (current, f"В категории «{filters.category}» ничего нет: показаны товары из других.")
        )
    if current.in_stock:
        current = replace(current, in_stock=False)
        steps.append((current, "В наличии ничего подходящего нет: показаны товары под заказ."))
    if current.price_max is not None:
        limit = money(current.price_max)
        current = replace(current, price_max=None)
        steps.append(
            (
                current,
                f"До {limit} ничего не нашлось: показаны ближайшие варианты дороже."
                " Прямо скажи покупателю, что они выше его бюджета.",
            )
        )
    return steps


def _lead_outcome(lead: Lead, products: list[Product], *, repeated: bool) -> ToolOutcome:
    number = str(lead.id)[:8]
    total = lead.total_kzt or 0
    result: dict[str, Any] = {"lead_number": number, "total_kzt": total, "items": lead.items}
    if repeated:
        result["note"] = "заявка с этими товарами уже оформлена, новую не создаём"
    context = [product_item(p) for p in products]
    context.append({"type": "lead", "id": str(lead.id), "number": number, "total_kzt": total})
    return ToolOutcome(result, context)


@dataclass
class ToolBox(BookingTools):
    tenant_id: uuid.UUID
    conversation_id: uuid.UUID
    ml: SearchML
    queue: Queue
    sandbox: bool = False
    lang: str | None = None
    customer_message_id: uuid.UUID | None = None

    async def notify(self, event: str, payload: dict[str, Any]) -> None:
        if self.sandbox:
            return
        await self.queue.enqueue(NOTIFY, str(self.tenant_id), event, payload)

    async def search_products(
        self,
        query: str,
        budget_max: int | None = None,
        in_stock: bool | None = None,
        category: str | None = None,
    ) -> ToolOutcome:
        requested = ProductFilters(price_max=budget_max, in_stock=bool(in_stock), category=category)
        notes: list[str] = []
        found = await self.find(query, requested, record=not self.sandbox)
        used = requested
        for relaxed, note in relaxations(requested):
            if any(not hit.weak for hit in found):
                break
            wider = await self.find(query, relaxed)
            if not found:
                found, used, notes = wider, relaxed, [note]
            elif fitting := [hit for hit in wider if not hit.weak]:
                shown = {hit.id for hit in fitting}
                found = fitting + [hit for hit in found if hit.id not in shown]
                used, notes = relaxed, [note]
        items = [product_item(hit) for hit in found]
        if items and all(i["stock"] == 0 for i in items):
            shown = {i["id"] for i in items}
            spare = await self.find(query, replace(used, in_stock=True))
            if not spare and used.category:
                spare = await self.find(query, replace(used, in_stock=True, category=None))
            extra = [
                {**{k: v for k, v in product_item(hit).items() if k != "weak"}, "alternative": True}
                for hit in spare
                if str(hit.id) not in shown and hit.stock != 0
            ][:MAX_ALTERNATIVES]
            if extra:
                items += extra
                notes.append(
                    "Найденного нет в наличии: предложи похожие товары в наличии из списка."
                )
        result: dict[str, Any] = {"products": [_public(i) for i in items]}
        if notes:
            result["note"] = " ".join(notes)
        return ToolOutcome(result, items, notes=notes)

    async def find(
        self, query: str, filters: ProductFilters, *, record: bool = False
    ) -> list[ProductHit]:
        found = await search_products(
            self.tenant_id,
            query,
            filters,
            ml=self.ml,
            lang=self.lang,
            conversation_id=self.conversation_id,
            record=record,
        )
        return found.items

    async def get_product(self, sku: str) -> ToolOutcome:
        code = sku_norm(sku)
        async with tenant_session(self.tenant_id) as session:
            product = await session.scalar(
                select(Product).where(Product.sku_norm == code, Product.is_active)
            )
        if product is None:
            return ToolOutcome({"error": f"товар с артикулом {sku} не найден"})
        item = product_item(product)
        return ToolOutcome({"product": _public(item)}, [item])

    async def search_kb(self, query: str) -> ToolOutcome:
        found = await search_kb(
            self.tenant_id,
            query,
            ml=self.ml,
            lang=self.lang,
            conversation_id=self.conversation_id,
            record=not self.sandbox,
        )
        items = [kb_item(hit) for hit in found.items]
        return ToolOutcome({"articles": [_public(i) for i in items]}, items)

    async def create_lead(
        self,
        items: list[dict[str, Any]],
        contact_phone: str,
        contact_name: str | None = None,
        address: str | None = None,
        delivery_time: str | None = None,
        comment: str | None = None,
    ) -> ToolOutcome:
        try:
            phone = normalize_phone(contact_phone)
        except ValueError:
            return ToolOutcome({"error": "телефон не распознан, попроси номер в формате +7…"})
        # Ключ — артикул, а у позиции без артикула (обычно это услуга) — её точное название.
        wanted: dict[str, int] = {}
        titles: dict[str, str] = {}
        for item in items:
            raw = str(item.get("sku") or "")
            if code := sku_norm(raw):
                wanted[code] = min(MAX_QTY, max(1, int(item.get("qty") or 1)))
                titles[name_hash(raw)] = code
        if not wanted:
            return ToolOutcome({"error": "в заявке нет товаров"})
        async with tenant_session(self.tenant_id) as session:
            rows = await session.scalars(
                select(Product).where(
                    or_(
                        Product.sku_norm.in_(list(wanted)),
                        and_(Product.sku_norm.is_(None), Product.name_hash.in_(list(titles))),
                    ),
                    Product.is_active,
                )
            )
            products: dict[str, Product] = {}
            for p in rows:
                if p.sku_norm:
                    products[p.sku_norm] = p
                elif p.name_hash:
                    products.setdefault(titles[p.name_hash], p)
            missing = [code for code in wanted if code not in products]
            if missing:
                return ToolOutcome(
                    {"error": f"нет товаров с артикулами: {', '.join(map(str, missing))}"}
                )
            short = [
                f"{p.sku or p.name}: в наличии {p.stock}"
                for code, p in products.items()
                if p.stock is not None and wanted[code] > p.stock
            ]
            if short:
                return ToolOutcome(
                    {
                        "error": "не хватает на складе ("
                        + "; ".join(short)
                        + "): предложи доступное количество или передай диалог менеджеру"
                    }
                )
            lines: list[dict[str, Any]] = [
                {"sku": p.sku, "name": p.name, "qty": wanted[code], "price": p.price}
                for code, p in products.items()
            ]
            total = sum((p.price or 0) * wanted[code] for code, p in products.items())
            given = {
                "contact_name": contact_name,
                "address": address,
                "delivery_note": delivery_time,
                "comment": comment,
            }
            details = {column: value for column, value in given.items() if value}
            repeated = await self.recent_lead(session, phone, lines)
            if repeated is not None:
                changed = {k: v for k, v in details.items() if getattr(repeated, k) != v}
                for column, value in changed.items():
                    setattr(repeated, column, value)
                lead, created = repeated, False
            else:
                changed = {}
                lead = Lead(
                    tenant_id=self.tenant_id,
                    conversation_id=self.conversation_id,
                    items=lines,
                    total_kzt=total,
                    contact_phone=phone,
                    **details,
                )
                session.add(lead)
                created = True
                if not self.sandbox:
                    emit(session, "lead.created", lead)
            await session.flush()
            outcome = _lead_outcome(lead, list(products.values()), repeated=not created)
            payload = {"lead_id": str(lead.id), "total_kzt": lead.total_kzt}
        if created:
            if not self.sandbox:
                await enqueue_leads(self.queue, self.tenant_id, "lead.created", [lead.id])
            await poke(self.tenant_id)
            await self.notify("lead.created", payload)
        elif changed:
            await poke(self.tenant_id)
            await self.notify("lead.updated", {**payload, "fields": sorted(changed)})
        return outcome

    async def notify_when_available(self, sku: str) -> ToolOutcome:
        code = sku_norm(sku)
        async with tenant_session(self.tenant_id) as session:
            if not await waits_enabled(session):
                return ToolOutcome({"error": "лист ожидания выключен: предложи позвать менеджера"})
            product = await session.scalar(
                select(Product)
                .where(
                    Product.is_active,
                    Product.sku_norm == code if code else Product.name_hash == name_hash(sku),
                )
                .limit(1)
            )
            if product is None:
                return ToolOutcome({"error": f"нет товара с артикулом {sku}"})
            if product.stock != 0:
                return ToolOutcome(
                    {
                        "error": "товар не отмечен как закончившийся:"
                        " проверь наличие через get_product"
                    },
                    [product_item(product)],
                )
            result: dict[str, Any] = {
                "ok": True,
                "message": "покупатель в листе ожидания: магазин напишет, когда товар появится",
            }
            if self.sandbox:
                result["note"] = "песочница: лист ожидания не сохранён"
                return ToolOutcome(result, [product_item(product)])
            customer_id = await session.scalar(
                select(Conversation.customer_id).where(Conversation.id == self.conversation_id)
            )
            if customer_id is None:
                return ToolOutcome({"error": "покупатель не найден"})
            added = await add_wait(
                session, self.tenant_id, product.id, customer_id, self.conversation_id
            )
            if added is None:
                result["note"] = "покупатель уже ждёт этот товар"
        return ToolOutcome(result, [product_item(product)])

    async def recent_lead(
        self, session: AsyncSession, phone: str, lines: list[dict[str, Any]]
    ) -> Lead | None:
        rows = await session.scalars(
            select(Lead)
            .where(
                Lead.conversation_id == self.conversation_id,
                Lead.contact_phone == phone,
                Lead.status.in_(OPEN_LEAD),
                Lead.created_at >= func.now() - REPEAT_WINDOW,
            )
            .order_by(Lead.created_at.desc())
            .with_for_update()
        )
        basket = _basket(lines)
        return next((lead for lead in rows if _basket(lead.items) == basket), None)

    async def handoff(self, reason: str, *, paused_reason: str | None = None) -> ToolOutcome:
        async with tenant_session(self.tenant_id) as session:
            conversation = await session.scalar(
                select(Conversation)
                .where(Conversation.id == self.conversation_id)
                .with_for_update(key_share=True)
            )
            if conversation is not None and conversation.mode == "bot":
                incoming = (
                    await session.get(Message, self.customer_message_id)
                    if self.customer_message_id
                    else None
                )
                stored = (incoming.trace or {}) if incoming is not None else {}
                if not stored.get("manager_takeover"):
                    conversation.mode = "human"
                    if paused_reason:
                        conversation.paused_reason = paused_reason
                    if incoming is not None:
                        incoming.trace = {**stored, "bot_handoff": paused_reason or "handoff"}
        await self.notify(
            "handoff", {"conversation_id": str(self.conversation_id), "reason": reason}
        )
        return ToolOutcome(
            {"ok": True, "message": "менеджер подключится к диалогу"}, human_mode=True
        )

    async def run(self, call: ToolCall) -> ToolOutcome:
        schema = ARGS.get(call.name)
        if schema is None:
            return ToolOutcome({"error": f"неизвестный инструмент {call.name}"})
        try:
            args = schema.model_validate(call.args)
        except ValidationError as exc:
            return ToolOutcome({"error": f"неверные аргументы: {explain(exc)}"})
        try:
            outcome: ToolOutcome = await getattr(self, call.name)(**args.model_dump())
        except Exception:
            log.exception("agent.tool_failed", tool=call.name)
            return ToolOutcome({"error": TOOL_FAILED})
        return outcome
