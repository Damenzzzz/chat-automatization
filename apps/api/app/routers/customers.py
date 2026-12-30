import csv
import io
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel
from sqlalchemy import case, func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import Select

from app.auth.deps import Principal, TenantDb, require_role
from app.customer_timeline import Timeline, load_timeline
from app.customers import (
    TAG_LENGTH,
    CustomerPatch,
    LeadBrief,
    apply_customer_patch,
    load_customer,
)
from app.models import Appointment, AuditLog, Channel, Conversation, Customer, Lead, Staff
from app.routers.leads import EXPORT_LIMIT, csv_cell, like_pattern, when

router = APIRouter(prefix="/customers", tags=["customers"])
log = structlog.get_logger()

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
DETAIL_LIMIT = 20

CHANNEL_RU = {
    "whatsapp": "WhatsApp",
    "instagram": "Instagram",
    "telegram": "Telegram",
    "web": "Сайт",
}
LANG_RU = {
    "ru": "Русский",
    "kk": "Казахский",
    "mixed": "Русский и казахский",
}


class CustomerRow(BaseModel):
    id: uuid.UUID
    name: str | None
    phone: str | None
    channel: str
    lang: str | None
    tags: list[str]
    note: str | None
    dialogs: int
    last_message_at: datetime | None
    last_conversation_id: uuid.UUID | None
    leads_count: int
    leads_total_kzt: int


class CustomerList(BaseModel):
    total: int
    items: list[CustomerRow]


class CustomerConversationBrief(BaseModel):
    id: uuid.UUID
    channel: str
    mode: str
    status: str
    last_message_at: datetime | None


class VisitBrief(BaseModel):
    id: uuid.UUID
    starts_at: datetime
    service_name: str | None
    staff_name: str
    status: str


class CustomerDetail(CustomerRow):
    first_seen_at: datetime
    last_visit: VisitBrief | None
    next_visit: VisitBrief | None
    marketing_opt_out: bool
    marketing_opt_out_at: datetime | None
    conversations: list[CustomerConversationBrief]
    leads: list[LeadBrief]


def _conversation_stats() -> Any:
    return (
        select(
            Conversation.customer_id.label("customer_id"),
            func.count(Conversation.id).label("dialogs"),
            func.max(Conversation.last_message_at).label("last_message_at"),
        )
        .where(Conversation.sandbox.is_(False))
        .group_by(Conversation.customer_id)
        .subquery()
    )


def _newest_first(last_message_at: Any) -> tuple[Any, ...]:
    return last_message_at.desc().nulls_last(), Customer.created_at.desc(), Customer.id.desc()


def found_customers(q: str | None = None, tag: str | None = None) -> Select[Any]:
    stats = _conversation_stats()
    query = select(Customer.id, stats.c.dialogs, stats.c.last_message_at).join(
        stats, stats.c.customer_id == Customer.id
    )
    if q and q.strip():
        text = q.strip()
        like = like_pattern(text)
        digits = "".join(ch for ch in text if ch.isdigit())
        found = [Customer.name.ilike(like)]
        if len(digits) >= 3:
            found.append(Customer.phone.like(f"%{digits}%"))
        query = query.where(or_(*found))
    if tag:
        query = query.where(Customer.tags.contains([tag]))
    return query.order_by(*_newest_first(stats.c.last_message_at))


def customer_rows(found: Select[Any]) -> Select[Any]:
    """Заявки и последний диалог считаются только для выбранных покупателей."""
    page = found.add_columns(func.count().over().label("total")).cte("page")
    lead_stats = (
        select(
            Conversation.customer_id.label("customer_id"),
            func.count(Lead.id).label("leads_count"),
            func.coalesce(
                func.sum(
                    case(
                        (Lead.status != "cancelled", func.coalesce(Lead.total_kzt, 0)),
                        else_=0,
                    )
                ),
                0,
            ).label("leads_total_kzt"),
        )
        .select_from(Lead)
        .join(Conversation, Conversation.id == Lead.conversation_id)
        .where(Conversation.sandbox.is_(False), Conversation.customer_id.in_(select(page.c.id)))
        .group_by(Conversation.customer_id)
        .subquery()
    )
    last_conv = (
        select(Conversation.id.label("id"))
        .where(Conversation.customer_id == Customer.id, Conversation.sandbox.is_(False))
        .order_by(Conversation.last_message_at.desc().nulls_last(), Conversation.created_at.desc())
        .limit(1)
        .lateral("last_conv")
    )
    return (
        select(
            Customer,
            page.c.dialogs,
            page.c.last_message_at,
            last_conv.c.id,
            func.coalesce(lead_stats.c.leads_count, 0),
            func.coalesce(lead_stats.c.leads_total_kzt, 0),
            page.c.total,
        )
        .join(page, page.c.id == Customer.id)
        .outerjoin(lead_stats, lead_stats.c.customer_id == Customer.id)
        .outerjoin(last_conv, true())
        .order_by(*_newest_first(page.c.last_message_at))
    )


def customer_row(row: Any) -> CustomerRow:
    customer, dialogs, last_message_at, last_conversation_id, leads_count, leads_total_kzt = row[:6]
    return CustomerRow(
        id=customer.id,
        name=customer.name,
        phone=customer.phone,
        channel=customer.channel,
        lang=customer.lang,
        tags=customer.tags or [],
        note=customer.note,
        dialogs=int(dialogs or 0),
        last_message_at=last_message_at,
        last_conversation_id=last_conversation_id,
        leads_count=int(leads_count or 0),
        leads_total_kzt=int(leads_total_kzt or 0),
    )


@router.get("")
async def list_customers(
    principal: Member,
    db: TenantDb,
    q: Annotated[str | None, Query(max_length=100)] = None,
    tag: Annotated[str | None, Query(max_length=TAG_LENGTH)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> CustomerList:
    base = found_customers(q=q, tag=tag)
    rows = (await db.execute(customer_rows(base.limit(limit).offset(offset)))).all()
    if rows:
        total = int(rows[0][-1])
    elif offset > 0:
        total = int(await db.scalar(select(func.count()).select_from(base.subquery())) or 0)
    else:
        total = 0
    return CustomerList(total=total, items=[customer_row(row) for row in rows])


@router.get("/export")
async def export_customers(
    principal: Owner,
    db: TenantDb,
    q: Annotated[str | None, Query(max_length=100)] = None,
    tag: Annotated[str | None, Query(max_length=TAG_LENGTH)] = None,
) -> Response:
    rows = (
        await db.execute(customer_rows(found_customers(q=q, tag=tag).limit(EXPORT_LIMIT)))
    ).all()
    buffer = io.StringIO()
    writer = csv.writer(buffer, delimiter=";")
    writer.writerow(
        [
            "Имя",
            "Телефон",
            "Канал",
            "Язык",
            "Метки",
            "Диалогов",
            "Заявок",
            "Сумма заявок, ₸",
            "Последнее сообщение (UTC)",
            "Заметка",
        ]
    )
    for row in rows:
        item = customer_row(row)
        cells = [
            item.name,
            item.phone,
            CHANNEL_RU.get(item.channel, item.channel),
            LANG_RU.get(item.lang or "", item.lang or ""),
            ", ".join(item.tags),
            item.dialogs,
            item.leads_count,
            item.leads_total_kzt,
            when(item.last_message_at),
            item.note,
        ]
        writer.writerow([csv_cell(cell) for cell in cells])
    if principal.actor_id:
        db.add(
            AuditLog(
                tenant_id=principal.tenant_id,
                actor_id=principal.actor_id,
                action="GET /customers/export",
                details={"impersonation": True, "rows": len(rows)},
            )
        )
    log.info(
        "customers.exported",
        tenant_id=str(principal.tenant_id),
        user_id=str(principal.actor_id or principal.user_id),
        rows=len(rows),
    )
    return Response(
        content=buffer.getvalue().encode("utf-8-sig"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="customers.csv"',
            "Cache-Control": "no-store",
        },
    )


async def visit_summary(
    db: AsyncSession, customer_id: uuid.UUID, own_conversations: Select[Any]
) -> tuple[VisitBrief | None, VisitBrief | None]:
    now = datetime.now(UTC)
    mine = or_(
        Appointment.customer_id == customer_id,
        Appointment.conversation_id.in_(own_conversations),
    )
    columns = (
        Appointment.id,
        Appointment.starts_at,
        Appointment.service_name,
        Staff.name,
        Appointment.status,
    )
    base = select(*columns).join(Staff, Staff.id == Appointment.staff_id).where(mine)
    past = (
        base.where(Appointment.starts_at <= now, Appointment.status.in_(("done", "booked")))
        .order_by(Appointment.starts_at.desc())
        .limit(1)
    )
    future = (
        base.where(Appointment.starts_at > now, Appointment.status.in_(("pending", "booked")))
        .order_by(Appointment.starts_at)
        .limit(1)
    )
    rows = (await db.execute(select(past.subquery()).union_all(select(future.subquery())))).all()
    found = [
        VisitBrief(id=r[0], starts_at=r[1], service_name=r[2], staff_name=r[3], status=r[4])
        for r in rows
    ]
    last = next((v for v in found if v.starts_at <= now), None)
    upcoming = next((v for v in found if v.starts_at > now), None)
    return last, upcoming


async def customer_detail(db: AsyncSession, customer_id: uuid.UUID) -> CustomerDetail:
    row = (
        await db.execute(customer_rows(found_customers().where(Customer.id == customer_id)))
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "customer_not_found")
    customer: Customer = row[0]
    own_conversations = select(Conversation.id).where(
        Conversation.customer_id == customer_id, Conversation.sandbox.is_(False)
    )
    conv_rows = await db.execute(
        select(
            Conversation.id,
            func.coalesce(Channel.type, Customer.channel),
            Conversation.mode,
            Conversation.status,
            Conversation.last_message_at,
        )
        .join(Customer, Customer.id == Conversation.customer_id)
        .outerjoin(Channel, Channel.id == Conversation.channel_id)
        .where(Conversation.customer_id == customer_id, Conversation.sandbox.is_(False))
        .order_by(Conversation.last_message_at.desc().nulls_last(), Conversation.created_at.desc())
        .limit(DETAIL_LIMIT)
    )
    leads = await db.scalars(
        select(Lead)
        .where(Lead.conversation_id.in_(own_conversations))
        .order_by(Lead.created_at.desc())
        .limit(DETAIL_LIMIT)
    )
    last_visit, next_visit = await visit_summary(db, customer_id, own_conversations)
    return CustomerDetail(
        **customer_row(row).model_dump(),
        first_seen_at=customer.created_at,
        last_visit=last_visit,
        next_visit=next_visit,
        marketing_opt_out=customer.marketing_opt_out,
        marketing_opt_out_at=customer.marketing_opt_out_at,
        conversations=[
            CustomerConversationBrief(
                id=conv_id,
                channel=channel,
                mode=mode,
                status=conv_status,
                last_message_at=last_message_at,
            )
            for conv_id, channel, mode, conv_status, last_message_at in conv_rows
        ],
        leads=[
            LeadBrief(
                id=lead.id,
                status=lead.status,
                total_kzt=lead.total_kzt,
                created_at=lead.created_at,
            )
            for lead in leads
        ],
    )


@router.get("/{customer_id}")
async def get_customer(customer_id: uuid.UUID, principal: Member, db: TenantDb) -> CustomerDetail:
    return await customer_detail(db, customer_id)


@router.get("/{customer_id}/timeline")
async def get_customer_timeline(
    customer_id: uuid.UUID,
    principal: Member,
    db: TenantDb,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    before: Annotated[str | None, Query(max_length=80)] = None,
) -> Timeline:
    await load_customer(db, customer_id)
    return await load_timeline(db, customer_id, limit=limit, before=before)


@router.patch("/{customer_id}")
async def update_customer(
    customer_id: uuid.UUID, body: CustomerPatch, principal: Member, db: TenantDb
) -> CustomerDetail:
    customer = await load_customer(db, customer_id)
    apply_customer_patch(customer, body)
    await db.flush()
    return await customer_detail(db, customer.id)
