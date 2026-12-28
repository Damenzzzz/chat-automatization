import uuid
from datetime import datetime
from typing import Any, Literal

from fastapi import HTTPException, status
from pydantic import BaseModel
from sqlalchemy import (
    String,
    Text,
    cast,
    func,
    literal,
    null,
    or_,
    select,
    tuple_,
    union_all,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Appointment,
    Campaign,
    CampaignRecipient,
    Channel,
    Conversation,
    Customer,
    Followup,
    Lead,
    Message,
    Staff,
)

Kind = Literal["dialog", "handoff", "lead", "visit", "campaign", "followup"]

CHANNEL_RU = {
    "whatsapp": "WhatsApp",
    "instagram": "Instagram",
    "telegram": "Telegram",
    "web": "сайт",
}
CAMPAIGN_SHOWN = ("sent", "failed")


class TimelineItem(BaseModel):
    id: uuid.UUID
    kind: Kind
    at: datetime
    title: str
    detail: str | None
    status: str | None
    amount_kzt: int | None
    href: str


class Timeline(BaseModel):
    items: list[TimelineItem]
    next_before: str | None


def encode_cursor(at: datetime, item_id: uuid.UUID) -> str:
    return f"{at.isoformat()}_{item_id}"


def decode_cursor(value: str) -> tuple[datetime, uuid.UUID]:
    try:
        at, item_id = value.rsplit("_", 1)
        moment = datetime.fromisoformat(at)
        if moment.tzinfo is None:
            raise ValueError("naive")
        return moment, uuid.UUID(item_id)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "cursor_invalid") from exc


def _row(
    kind: str,
    item_id: Any,
    at: Any,
    ref: Any,
    name: Any = None,
    extra: Any = None,
    state: Any = None,
    amount: Any = None,
) -> list[Any]:
    def text(value: Any) -> Any:
        return cast(value if value is not None else null(), Text)

    return [
        item_id.label("id"),
        literal(kind, String).label("kind"),
        at.label("at"),
        ref.label("ref"),
        text(name).label("name"),
        text(extra).label("extra"),
        text(state).label("status"),
        (amount if amount is not None else cast(null(), Lead.total_kzt.type)).label("amount"),
    ]


def timeline_query(customer_id: uuid.UUID) -> Any:
    own = Conversation.customer_id == customer_id
    real = Conversation.sandbox.is_(False)
    channel_type = func.coalesce(Channel.type, Customer.channel)

    dialogs = (
        select(
            *_row(
                "dialog",
                Conversation.id,
                Conversation.created_at,
                Conversation.id,
                channel_type,
                state=Conversation.status,
            )
        )
        .join(Customer, Customer.id == Conversation.customer_id)
        .outerjoin(Channel, Channel.id == Conversation.channel_id)
        .where(own, real)
    )
    handed = func.coalesce(Message.trace.has_key("bot_handoff"), False)
    handoffs = (
        select(
            *_row(
                "handoff",
                Message.id,
                Message.created_at,
                Conversation.id,
                channel_type,
                handed,
            )
        )
        .join(Conversation, Conversation.id == Message.conversation_id)
        .join(Customer, Customer.id == Conversation.customer_id)
        .outerjoin(Channel, Channel.id == Conversation.channel_id)
        .where(
            own,
            real,
            Message.role == "customer",
            or_(Message.trace.has_key("bot_handoff"), Message.trace.has_key("manager_takeover")),
        )
    )
    leads = (
        select(
            *_row(
                "lead",
                Lead.id,
                Lead.created_at,
                Lead.id,
                Lead.items[0]["name"].astext,
                func.jsonb_array_length(Lead.items),
                Lead.status,
                Lead.total_kzt,
            )
        )
        .join(Conversation, Conversation.id == Lead.conversation_id)
        .where(own, real)
    )
    own_dialogs = select(Conversation.id).where(own, real)
    visits = (
        select(
            *_row(
                "visit",
                Appointment.id,
                Appointment.starts_at,
                Appointment.id,
                Appointment.service_name,
                Staff.name,
                Appointment.status,
            )
        )
        .join(Staff, Staff.id == Appointment.staff_id)
        .where(
            or_(
                Appointment.customer_id == customer_id,
                Appointment.conversation_id.in_(own_dialogs),
            )
        )
    )
    campaigns = (
        select(
            *_row(
                "campaign",
                CampaignRecipient.id,
                func.coalesce(CampaignRecipient.sent_at, CampaignRecipient.updated_at),
                Campaign.id,
                Campaign.name,
                CampaignRecipient.channel,
                CampaignRecipient.status,
            )
        )
        .join(Campaign, Campaign.id == CampaignRecipient.campaign_id)
        .where(
            CampaignRecipient.customer_id == customer_id,
            CampaignRecipient.status.in_(CAMPAIGN_SHOWN),
        )
    )
    followups = (
        select(
            *_row(
                "followup",
                Followup.id,
                func.coalesce(Followup.sent_at, Followup.created_at),
                Conversation.id,
                channel_type,
                state=Followup.status,
            )
        )
        .join(Conversation, Conversation.id == Followup.conversation_id)
        .join(Customer, Customer.id == Conversation.customer_id)
        .outerjoin(Channel, Channel.id == Conversation.channel_id)
        .where(own, real)
    )
    return union_all(dialogs, handoffs, leads, visits, campaigns, followups).subquery("timeline")


def _channel(value: str | None) -> str | None:
    return CHANNEL_RU.get(value or "", value) if value else None


def _lead_detail(first: str | None, count: str | None) -> str | None:
    total = int(count or 0)
    if not first:
        return None
    if total <= 1:
        return first
    return f"{first} и ещё {total - 1}"


def timeline_item(row: Any) -> TimelineItem:
    kind: Kind = row.kind
    ref = row.ref
    title: str
    detail: str | None = None
    href = f"/dialogs?id={ref}"
    if kind == "dialog":
        title = "Начат диалог"
        detail = _channel(row.name)
    elif kind == "handoff":
        title = "Бот передал менеджеру" if row.extra == "true" else "Менеджер взял диалог"
        detail = _channel(row.name)
    elif kind == "lead":
        title = f"Заявка №{str(ref)[:8]}"
        detail = _lead_detail(row.name, row.extra)
        href = f"/leads?id={ref}"
    elif kind == "visit":
        title = row.name or "Визит"
        detail = row.extra
        href = f"/schedule?id={ref}"
    elif kind == "campaign":
        title = row.name or "Рассылка"
        channel = _channel(row.extra)
        detail = f"Рассылка в {channel}" if channel else "Рассылка"
        href = f"/marketing?id={ref}"
    else:
        title = "Напоминание после диалога"
        detail = _channel(row.name)
    return TimelineItem(
        id=row.id,
        kind=kind,
        at=row.at,
        title=title,
        detail=detail,
        status=row.status,
        amount_kzt=row.amount,
        href=href,
    )


async def load_timeline(
    db: AsyncSession, customer_id: uuid.UUID, *, limit: int, before: str | None
) -> Timeline:
    feed = timeline_query(customer_id)
    query = select(feed)
    if before:
        at, item_id = decode_cursor(before)
        query = query.where(tuple_(feed.c.at, feed.c.id) < tuple_(literal(at), literal(item_id)))
    rows = (
        await db.execute(query.order_by(feed.c.at.desc(), feed.c.id.desc()).limit(limit + 1))
    ).all()
    items = [timeline_item(row) for row in rows[:limit]]
    last = items[-1] if len(rows) > limit else None
    return Timeline(items=items, next_before=encode_cursor(last.at, last.id) if last else None)
