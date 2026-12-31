import asyncio
import json
import time
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import datetime
from typing import Annotated, Any, Literal

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from redis.asyncio import Redis
from sqlalchemy import case, func, or_, select, true, update
from sqlalchemy import false as sql_false
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import Select

from app.agent.draft import NothingToAnswerError, draft_reply
from app.agent.look import photo_label
from app.agent.runtime import Agent, get_agent
from app.auth.deps import CurrentUser, Principal, TenantDb, impersonation_audit, require_role
from app.catalog.photos import cabinet_image
from app.channels.outbound import Outbound
from app.channels.registry import get_adapters
from app.channels.types import ChannelError, OutgoingMessage
from app.core.poke import cabinet_channel, poke
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.core.storage import Storage, get_storage
from app.customers import TAG_LENGTH, CustomerIn, LeadBrief, apply_customer_patch
from app.db.session import tenant_session
from app.llm import LLM, LLMError, get_llm
from app.mlclient import MLClient, get_ml_client
from app.models import (
    Appointment,
    Channel,
    Conversation,
    Customer,
    Lead,
    Message,
    Photo,
    Product,
    Staff,
    User,
)
from app.photos import PhotoError, fetch_photo
from app.routers.leads import (
    USER_LABEL,
    LeadOut,
    ensure_member,
    lead_links,
    lead_out,
    like_pattern,
    member_names,
)

router = APIRouter(prefix="/conversations", tags=["conversations"])
log = structlog.get_logger()

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Filter = Literal["all", "bot", "human", "leads", "mine", "unassigned"]
MAX_MESSAGES = 200
MAX_VISITS = 20
CUSTOMER_LEADS = 5
DRAFTS_PER_HOUR = 60
POLL_SECONDS = 5.0
SETTLE_SECONDS = 0.15
STREAM_SECONDS = 300
PING_SECONDS = 15


def get_outbound() -> Outbound:
    return Outbound(get_adapters())


class ConversationRow(BaseModel):
    id: uuid.UUID
    channel: str | None
    channel_name: str | None
    customer_name: str | None
    customer_phone: str | None
    mode: str
    status: str
    paused_reason: str | None
    last_message_at: datetime | None
    preview: str | None
    preview_role: str | None
    preview_photo: bool
    waiting: bool
    lead_status: str | None
    assignee_id: uuid.UUID | None
    assignee_name: str | None
    tags: list[str]


class Counts(BaseModel):
    all: int
    bot: int
    human: int
    leads: int
    waiting: int
    mine: int
    unassigned: int


class ConversationList(BaseModel):
    items: list[ConversationRow]
    counts: Counts
    next_before: datetime | None


class CardOut(BaseModel):
    id: uuid.UUID
    name: str
    sku: str | None
    price: int | None
    stock: int | None
    image: str | None

    @classmethod
    def of(cls, product: Product) -> "CardOut":
        link = product.photo_link
        return cls(
            id=product.id,
            name=product.name,
            sku=product.sku,
            price=product.price,
            stock=product.stock,
            image=cabinet_image(product.id, product.photo_key, [link] if link else []),
        )


class PhotoOut(BaseModel):
    id: uuid.UUID | None
    alt: str
    shot: str | None
    width: int | None
    height: int | None
    problem: Literal["expired", "failed"] | None


class MessageOut(BaseModel):
    id: uuid.UUID
    role: str
    content: str | None
    voice: bool
    photos: list[PhotoOut]
    created_at: datetime
    delivered: bool | None
    lang: str | None
    intent: str | None
    model: str | None
    latency_ms: int | None
    tokens_in: int | None
    tokens_out: int | None
    cached_tokens: int | None
    model_calls: int | None
    steps: list[dict[str, Any]]
    cards: list[CardOut]


class CustomerOut(BaseModel):
    id: uuid.UUID
    name: str | None
    phone: str | None
    channel: str
    lang: str | None
    note: str | None
    tags: list[str]
    marketing_opt_out: bool
    marketing_opt_out_at: datetime | None
    first_seen_at: datetime
    dialogs: int
    leads: list[LeadBrief]


class VisitLink(BaseModel):
    id: uuid.UUID
    starts_at: datetime
    service_name: str | None
    staff_name: str
    status: str
    lead_id: uuid.UUID | None


class ConversationDetail(ConversationRow):
    messages: list[MessageOut]
    leads: list[LeadOut]
    appointments: list[VisitLink]
    customer: CustomerOut
    helpful: bool | None
    rated_at: datetime | None


class AssignIn(BaseModel):
    assignee_id: uuid.UUID | None


class TagCount(BaseModel):
    tag: str
    count: int


class DraftOut(BaseModel):
    text: str
    verified: bool


class ReplyIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


def row_query() -> Select[Any]:
    last = (
        select(
            Message.content.label("content"),
            Message.role.label("role"),
            func.coalesce(Message.media["items"].contains([{"kind": "image"}]), sql_false()).label(
                "photo"
            ),
        )
        .where(Message.conversation_id == Conversation.id)
        .order_by(Message.created_at.desc())
        .limit(1)
        .lateral("last_message")
    )
    lead = (
        select(Lead.status.label("status"))
        .where(Lead.conversation_id == Conversation.id)
        .order_by(Lead.created_at.desc())
        .limit(1)
        .lateral("last_lead")
    )
    return (
        select(
            Conversation,
            Customer.name,
            Customer.phone,
            Customer.channel,
            Channel.name,
            last.c.content,
            last.c.role,
            lead.c.status,
            Customer.tags,
            USER_LABEL,
            last.c.photo,
        )
        .join(Customer, Customer.id == Conversation.customer_id)
        .outerjoin(Channel, Channel.id == Conversation.channel_id)
        .outerjoin(User, User.id == Conversation.assignee_id)
        .outerjoin(last, true())
        .outerjoin(lead, true())
        .where(Conversation.sandbox.is_(False))
    )


def row_values(row: Any) -> dict[str, Any]:
    conversation, name, phone, channel, channel_name, content, role, lead_status = row[:8]
    tags, assignee_name, photo = row[8:]
    return {
        "id": conversation.id,
        "channel": channel,
        "channel_name": channel_name,
        "customer_name": name,
        "customer_phone": phone,
        "mode": conversation.mode,
        "status": conversation.status,
        "paused_reason": conversation.paused_reason,
        "last_message_at": conversation.last_message_at,
        "preview": content,
        "preview_role": role,
        "preview_photo": bool(photo),
        "waiting": conversation.mode == "human" and role == "customer",
        "lead_status": lead_status,
        "assignee_id": conversation.assignee_id,
        "assignee_name": assignee_name,
        "tags": tags or [],
    }


async def conversation_counts(db: AsyncSession, user_id: uuid.UUID) -> Counts:
    with_lead = (
        select(func.count(Lead.conversation_id.distinct()))
        .join(Conversation, Conversation.id == Lead.conversation_id)
        .where(Conversation.sandbox.is_(False))
        .scalar_subquery()
    )
    last_role = (
        select(Message.role)
        .where(Message.conversation_id == Conversation.id)
        .order_by(Message.created_at.desc())
        .limit(1)
        .scalar_subquery()
        .correlate(Conversation)
    )
    human = Conversation.mode == "human"
    row = (
        await db.execute(
            select(
                func.count(),
                func.count(case((Conversation.mode == "bot", 1))),
                func.count(case((Conversation.mode == "human", 1))),
                with_lead,
                func.count(case(((Conversation.mode == "human") & (last_role == "customer"), 1))),
                func.count(case((human & (Conversation.assignee_id == user_id), 1))),
                func.count(case((human & Conversation.assignee_id.is_(None), 1))),
            ).where(Conversation.sandbox.is_(False))
        )
    ).one()
    return Counts(
        all=row[0],
        bot=row[1],
        human=row[2],
        leads=row[3],
        waiting=row[4],
        mine=row[5],
        unassigned=row[6],
    )


def matches(q: str) -> Any:
    like = like_pattern(q)
    digits = "".join(ch for ch in q if ch.isdigit())
    person = [Customer.name.ilike(like)]
    if len(digits) >= 3:
        person.append(Customer.phone.like(f"%{digits}%"))
    # Оба условия — по самому диалогу: один проход по сообщениям и один по покупателям.
    return or_(
        Conversation.customer_id.in_(select(Customer.id).where(or_(*person))),
        Conversation.id.in_(select(Message.conversation_id).where(Message.content.ilike(like))),
    )


@router.get("")
async def list_conversations(
    principal: Member,
    db: TenantDb,
    filter_: Annotated[Filter, Query(alias="filter")] = "all",
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    before: datetime | None = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    tag: Annotated[str | None, Query(max_length=TAG_LENGTH)] = None,
) -> ConversationList:
    query = row_query().where(Conversation.last_message_at.is_not(None))
    if q and q.strip():
        query = query.where(matches(q.strip()))
    if filter_ in ("bot", "human"):
        query = query.where(Conversation.mode == filter_)
    elif filter_ == "leads":
        query = query.where(select(Lead.id).where(Lead.conversation_id == Conversation.id).exists())
    elif filter_ == "mine":
        query = query.where(
            Conversation.mode == "human", Conversation.assignee_id == principal.user_id
        )
    elif filter_ == "unassigned":
        query = query.where(Conversation.mode == "human", Conversation.assignee_id.is_(None))
    if tag:
        query = query.where(Customer.tags.contains([tag]))
    if before:
        query = query.where(Conversation.last_message_at < before)
    rows = (
        await db.execute(query.order_by(Conversation.last_message_at.desc()).limit(limit + 1))
    ).all()
    items = [ConversationRow(**row_values(row)) for row in rows[:limit]]
    return ConversationList(
        items=items,
        counts=await conversation_counts(db, principal.user_id),
        next_before=items[-1].last_message_at if len(rows) > limit else None,
    )


@router.get("/tags")
async def list_tags(principal: Member, db: TenantDb) -> list[TagCount]:
    tag = func.unnest(Customer.tags).label("tag")
    rows = await db.execute(
        select(tag, func.count()).group_by(tag).order_by(func.count().desc(), tag).limit(100)
    )
    return [TagCount(tag=name, count=count) for name, count in rows]


async def stream_changes(
    tenant_id: uuid.UUID,
    is_disconnected: Callable[[], Awaitable[bool]],
    *,
    poll_seconds: float = POLL_SECONDS,
    max_seconds: float = STREAM_SECONDS,
) -> AsyncGenerator[str]:
    async with tenant_session(tenant_id) as session:
        since: datetime = (await session.execute(select(func.now()))).scalar_one()
    deadline = time.monotonic() + max_seconds
    pinged = time.monotonic()
    pubsub = get_redis().pubsub()
    await pubsub.subscribe(cabinet_channel(tenant_id))
    try:
        yield "retry: 3000\n\n"
        while time.monotonic() < deadline and not await is_disconnected():
            if await pubsub.get_message(ignore_subscribe_messages=True, timeout=poll_seconds):
                await asyncio.sleep(SETTLE_SECONDS)
            event = await changes_since(tenant_id, since)
            if event:
                since, data = event
                yield f"event: change\ndata: {data}\n\n"
                pinged = time.monotonic()
            elif time.monotonic() - pinged > PING_SECONDS:
                yield ": ping\n\n"
                pinged = time.monotonic()
    finally:
        await pubsub.aclose()  # type: ignore[no-untyped-call]


async def changes_since(tenant_id: uuid.UUID, since: datetime) -> tuple[datetime, str] | None:
    async with tenant_session(tenant_id) as session:
        rows = (
            await session.execute(
                select(Conversation.id, Conversation.updated_at).where(
                    Conversation.updated_at > since, Conversation.sandbox.is_(False)
                )
            )
        ).all()
        leads = (
            await session.execute(
                select(Lead.conversation_id, Lead.updated_at).where(Lead.updated_at > since)
            )
        ).all()
    if not rows and not leads:
        return None
    latest = max(moment for _, moment in [*rows, *leads])
    ids = sorted({str(i) for i, _ in [*rows, *leads] if i})
    return latest, json.dumps({"conversations": ids, "leads": bool(leads)})


@router.get("/stream")
async def stream(request: Request, principal: CurrentUser) -> StreamingResponse:
    return StreamingResponse(
        stream_changes(principal.tenant_id, request.is_disconnected),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


async def load_row(db: AsyncSession, conversation_id: uuid.UUID) -> Any:
    row = (await db.execute(row_query().where(Conversation.id == conversation_id))).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "conversation_not_found")
    return row


def photo_out(item: dict[str, Any], stored: set[str]) -> PhotoOut:
    photo_id = item.get("photo_id")
    kept = photo_id in stored
    return PhotoOut(
        id=uuid.UUID(photo_id) if photo_id and kept else None,
        alt=photo_label(item),
        shot=item.get("shot"),
        width=item.get("width"),
        height=item.get("height"),
        problem=None if kept else "expired" if photo_id else "failed",
    )


def message_out(message: Message, products: dict[str, Product], stored: set[str]) -> MessageOut:
    trace = message.trace or {}
    steps = list(trace.get("steps", []))
    llm_calls = trace.get("llm_calls")
    send = next((s for s in steps if s.get("node") in ("send", "manager")), None)
    cards = [
        CardOut.of(p)
        for p in (products[i] for i in (send or {}).get("products", []) if i in products)
    ]
    media = (message.media or {}).get("items", [])
    return MessageOut(
        id=message.id,
        role=message.role,
        content=message.content,
        voice=any(item.get("kind") == "audio" for item in media),
        photos=[photo_out(item, stored) for item in media if item.get("kind") == "image"],
        created_at=message.created_at,
        delivered=send.get("delivered") if send else None,
        lang=trace.get("lang"),
        intent=trace.get("intent"),
        model=message.model,
        latency_ms=message.latency_ms,
        tokens_in=message.tokens_in,
        tokens_out=message.tokens_out,
        cached_tokens=message.cached_tokens,
        model_calls=len(llm_calls) if isinstance(llm_calls, list) else None,
        steps=steps,
        cards=cards,
    )


async def load_products(db: AsyncSession, messages: list[Message]) -> dict[str, Product]:
    ids = {
        uuid.UUID(product_id)
        for message in messages
        for step in (message.trace or {}).get("steps", [])
        if step.get("node") == "send"
        for product_id in step.get("products", [])
    }
    if not ids:
        return {}
    rows = await db.scalars(select(Product).where(Product.id.in_(ids)))
    return {str(p.id): p for p in rows}


async def detail(db: AsyncSession, conversation_id: uuid.UUID) -> ConversationDetail:
    row = await load_row(db, conversation_id)
    messages = list(
        await db.scalars(
            select(Message)
            .where(Message.conversation_id == conversation_id)
            .order_by(Message.created_at.desc())
            .limit(MAX_MESSAGES)
        )
    )
    messages.reverse()
    products = await load_products(db, messages)
    kept = await db.scalars(select(Photo.id).where(Photo.conversation_id == conversation_id))
    stored = {str(photo_id) for photo_id in kept}
    leads = list(
        await db.scalars(
            select(Lead)
            .where(Lead.conversation_id == conversation_id)
            .order_by(Lead.created_at.desc())
        )
    )
    names = await member_names(db, [lead.assignee_id for lead in leads])
    links = await lead_links(db, [lead.id for lead in leads])
    visits = await db.execute(
        select(
            Appointment.id,
            Appointment.starts_at,
            Appointment.service_name,
            Staff.name,
            Appointment.status,
            Appointment.lead_id,
        )
        .join(Staff, Staff.id == Appointment.staff_id)
        .where(Appointment.conversation_id == conversation_id)
        .order_by(Appointment.starts_at.desc())
        .limit(MAX_VISITS)
    )
    return ConversationDetail(
        **row_values(row),
        messages=[message_out(m, products, stored) for m in messages],
        leads=[
            lead_out(
                lead,
                names.get(lead.assignee_id or uuid.UUID(int=0)),
                links.get(lead.id, (None, None)),
            )
            for lead in leads
        ],
        appointments=[
            VisitLink(
                id=visit_id,
                starts_at=starts_at,
                service_name=service_name,
                staff_name=staff_name,
                status=visit_status,
                lead_id=lead_id,
            )
            for visit_id, starts_at, service_name, staff_name, visit_status, lead_id in visits
        ],
        customer=await customer_out(db, row[0].customer_id),
        helpful=row[0].helpful,
        rated_at=row[0].rated_at,
    )


async def customer_out(db: AsyncSession, customer_id: uuid.UUID) -> CustomerOut:
    customer = await db.get(Customer, customer_id)
    assert customer is not None  # noqa: S101
    own = select(Conversation.id).where(
        Conversation.customer_id == customer_id, Conversation.sandbox.is_(False)
    )
    dialogs = await db.scalar(select(func.count()).select_from(own.subquery()))
    leads = await db.scalars(
        select(Lead)
        .where(Lead.conversation_id.in_(own))
        .order_by(Lead.created_at.desc())
        .limit(CUSTOMER_LEADS)
    )
    return CustomerOut(
        id=customer.id,
        name=customer.name,
        phone=customer.phone,
        channel=customer.channel,
        lang=customer.lang,
        note=customer.note,
        tags=customer.tags,
        marketing_opt_out=customer.marketing_opt_out,
        marketing_opt_out_at=customer.marketing_opt_out_at,
        first_seen_at=customer.created_at,
        dialogs=int(dialogs or 0),
        leads=[
            LeadBrief(id=x.id, status=x.status, total_kzt=x.total_kzt, created_at=x.created_at)
            for x in leads
        ],
    )


@router.get("/{conversation_id}")
async def get_conversation(
    conversation_id: uuid.UUID, principal: Member, db: TenantDb
) -> ConversationDetail:
    return await detail(db, conversation_id)


@router.get("/{conversation_id}/photos/{photo_id}", response_class=Response)
async def get_photo(
    conversation_id: uuid.UUID,
    photo_id: uuid.UUID,
    principal: Member,
    db: TenantDb,
    storage: Annotated[Storage, Depends(get_storage)],
) -> Response:
    photo = await db.get(Photo, photo_id)
    if photo is None or photo.conversation_id != conversation_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "photo_not_found")
    try:
        data = await fetch_photo(storage, photo)
    except PhotoError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from None
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={
            "Cache-Control": "private, max-age=3600",
            "Content-Disposition": f'inline; filename="photo-{photo.id}.jpg"',
            "Content-Security-Policy": "default-src 'none'",
            "X-Content-Type-Options": "nosniff",
        },
    )


def own_user(principal: Principal) -> uuid.UUID | None:
    # Админ Satushy под чужим магазином в ответственные не попадает: его нет в команде.
    return None if principal.actor_id else principal.user_id


async def set_mode(
    db: AsyncSession, conversation_id: uuid.UUID, mode: str, assignee: uuid.UUID | None
) -> None:
    conversation = await db.scalar(
        select(Conversation)
        .where(Conversation.id == conversation_id)
        .with_for_update(key_share=True)
    )
    if conversation is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "conversation_not_found")
    conversation.mode = mode
    conversation.paused_reason = None
    conversation.assignee_id = assignee
    if mode == "human":
        incoming = await db.scalar(
            select(Message)
            .where(Message.conversation_id == conversation_id, Message.role == "customer")
            .order_by(Message.created_at.desc())
            .limit(1)
            .with_for_update()
        )
        if incoming is not None:
            incoming.trace = {**(incoming.trace or {}), "manager_takeover": True}
    await db.flush()
    await poke(conversation.tenant_id)


@router.post("/{conversation_id}/takeover")
async def takeover(conversation_id: uuid.UUID, principal: Member, db: TenantDb) -> ConversationRow:
    await set_mode(db, conversation_id, "human", own_user(principal))
    return ConversationRow(**row_values(await load_row(db, conversation_id)))


@router.post("/{conversation_id}/release")
async def release(conversation_id: uuid.UUID, principal: Member, db: TenantDb) -> ConversationRow:
    await set_mode(db, conversation_id, "bot", None)
    return ConversationRow(**row_values(await load_row(db, conversation_id)))


@router.post("/{conversation_id}/reply", status_code=status.HTTP_201_CREATED)
async def reply(
    conversation_id: uuid.UUID,
    body: ReplyIn,
    principal: Member,
    db: TenantDb,
    outbound: Annotated[Outbound, Depends(get_outbound)],
    agent: Annotated[Agent, Depends(get_agent)],
) -> MessageOut:
    row = await load_row(db, conversation_id)
    conversation: Conversation = row[0]
    if conversation.channel_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "channel_missing")
    channel_status = await db.scalar(
        select(Channel.status).where(Channel.id == conversation.channel_id)
    )
    if channel_status is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "channel_missing")
    if channel_status == "disabled":
        raise HTTPException(status.HTTP_409_CONFLICT, "channel_disabled")
    external_id = await db.scalar(
        select(Customer.external_id).where(Customer.id == conversation.customer_id)
    )
    assert external_id is not None  # noqa: S101
    text = body.text.strip()
    if not text:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "reply_empty")
    step: dict[str, Any] = {"node": "manager", "user_id": str(principal.user_id)}
    try:
        await outbound.send(conversation.channel_id, external_id, OutgoingMessage(text=text))
        step["delivered"] = True
    except ChannelError as exc:
        log.warning("manager.send_failed", conversation_id=str(conversation_id), error=str(exc))
        step |= {"delivered": False, "error": str(exc)}
    message = Message(
        tenant_id=principal.tenant_id,
        conversation_id=conversation_id,
        role="manager",
        content=text,
        trace={"steps": [step]},
    )
    db.add(message)
    await db.flush()
    await db.execute(
        update(Conversation)
        .where(Conversation.id == conversation_id)
        .values(
            mode="human",
            paused_reason=None,
            last_message_at=func.now(),
            assignee_id=func.coalesce(Conversation.assignee_id, own_user(principal)),
        )
    )
    await db.refresh(message)
    await poke(principal.tenant_id)
    if step["delivered"]:
        await agent.remember_manager_reply(conversation_id, text)
    return message_out(message, {}, set())


@router.patch("/{conversation_id}")
async def assign(
    conversation_id: uuid.UUID, body: AssignIn, principal: Member, db: TenantDb
) -> ConversationRow:
    row = await load_row(db, conversation_id)
    if body.assignee_id:
        await ensure_member(db, body.assignee_id)
    row[0].assignee_id = body.assignee_id
    await db.flush()
    await poke(principal.tenant_id)
    return ConversationRow(**row_values(await load_row(db, conversation_id)))


@router.patch("/{conversation_id}/customer")
async def update_customer(
    conversation_id: uuid.UUID, body: CustomerIn, principal: Member, db: TenantDb
) -> CustomerOut:
    row = await load_row(db, conversation_id)
    customer = await db.get(Customer, row[0].customer_id)
    assert customer is not None  # noqa: S101
    apply_customer_patch(customer, body)
    await db.flush()
    return await customer_out(db, customer.id)


@router.post("/{conversation_id}/draft")
async def draft(
    conversation_id: uuid.UUID,
    principal: Member,
    request: Request,
    redis: Annotated[Redis, Depends(get_redis)],
    llm: Annotated[LLM | None, Depends(get_llm)],
    ml: Annotated[MLClient, Depends(get_ml_client)],
) -> DraftOut:
    async with tenant_session(principal.tenant_id) as session:
        await load_row(session, conversation_id)
    if llm is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "llm_unavailable")
    await limit(redis, f"draft:{principal.tenant_id}", DRAFTS_PER_HOUR, 3600)
    try:
        result = await draft_reply(principal.tenant_id, conversation_id, llm, ml)
    except NothingToAnswerError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, "nothing_to_answer") from exc
    except LLMError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "llm_failed") from exc
    if audit := impersonation_audit(principal, request):
        async with tenant_session(principal.tenant_id) as session:
            session.add(audit)
    return DraftOut(text=result.text, verified=result.verified)
