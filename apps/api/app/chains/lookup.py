import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.customers import TAG_LENGTH
from app.models import Appointment, Conversation, Customer, Lead, Post
from app.models.booking import ACTIVE_STATUSES

MAX_TAGS = 20


async def dialog_customer(
    session: AsyncSession, conversation_id: uuid.UUID | None
) -> tuple[uuid.UUID, uuid.UUID] | None:
    if conversation_id is None:
        return None
    row = (
        await session.execute(
            select(Conversation.customer_id, Conversation.id).where(
                Conversation.id == conversation_id, Conversation.sandbox.is_(False)
            )
        )
    ).first()
    return (row[0], row[1]) if row else None


async def lead_customer(session: AsyncSession, lead: Lead) -> tuple[uuid.UUID, uuid.UUID] | None:
    return await dialog_customer(session, lead.conversation_id)


async def visit_customer(
    session: AsyncSession, appointment: Appointment
) -> tuple[uuid.UUID, uuid.UUID | None] | None:
    found = await dialog_customer(session, appointment.conversation_id)
    if found:
        return found
    if appointment.customer_id:
        return appointment.customer_id, None
    return None


async def has_future_visit(session: AsyncSession, customer_id: uuid.UUID, now: datetime) -> bool:
    found = await session.scalar(
        select(Appointment.id)
        .outerjoin(Conversation, Conversation.id == Appointment.conversation_id)
        .where(
            (Appointment.customer_id == customer_id) | (Conversation.customer_id == customer_id),
            Appointment.status.in_(ACTIVE_STATUSES),
            Appointment.starts_at > now,
        )
        .limit(1)
    )
    return found is not None


async def add_tag(session: AsyncSession, customer_id: uuid.UUID, tag: str) -> str:
    """Метка покупателю: `added`, `exists` или `full` (уже 20 меток)."""
    customer = await session.get(Customer, customer_id, with_for_update=True)
    if customer is None:
        return "missing"
    label = " ".join(tag.split())[:TAG_LENGTH].strip()
    tags = list(customer.tags or [])
    if any(t.casefold() == label.casefold() for t in tags):
        return "exists"
    if len(tags) >= MAX_TAGS:
        return "full"
    customer.tags = [*tags, label]
    return "added"


def draft_post(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    topic: str,
    body: str,
    product_ids: list[uuid.UUID] | None = None,
) -> Post:
    post = Post(
        id=uuid.uuid4(),
        tenant_id=tenant_id,
        topic=topic[:200],
        kind="other",
        body=body,
        lang="ru",
        platforms=[],
        product_ids=product_ids or [],
        status="draft",
    )
    session.add(post)
    return post


async def customer_lang(session: AsyncSession, customer_id: uuid.UUID) -> str | None:
    return await session.scalar(select(Customer.lang).where(Customer.id == customer_id))
