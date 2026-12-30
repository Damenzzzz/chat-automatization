"""Заявка от покупателя: общий код для инструмента бота и формы в чате на сайте."""

import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.catalog.normalize import name_hash, sku_norm
from app.chains.events import emit
from app.core.poke import poke
from app.core.queue import Queue
from app.integrations.events import enqueue_leads
from app.models import Conversation, Lead, Product
from app.seed import DEMO_TENANT_ID

NOTIFY = "notify_manager"
REPEAT_WINDOW = timedelta(minutes=30)
OPEN_LEAD = ("new", "in_progress")


@dataclass(frozen=True)
class Line:
    product: Product
    qty: int

    @property
    def short(self) -> bool:
        return self.product.stock is not None and self.qty > self.product.stock


@dataclass(frozen=True)
class SavedLead:
    lead: Lead
    lead_id: uuid.UUID
    total_kzt: int
    created: bool
    changed: list[str]


def lead_number(lead_id: uuid.UUID) -> str:
    return str(lead_id)[:8]


def basket(items: list[Any]) -> set[tuple[str | None, int]]:
    return {
        (
            sku_norm(str(i.get("sku") or "")) or name_hash(str(i.get("name") or "")),
            int(i.get("qty") or 1),
        )
        for i in items
    }


def hide_contacts(phone: str, details: dict[str, str | None]) -> tuple[str, dict[str, str | None]]:
    """Демо-магазин общий: заявки из чата видит каждый гость, чужие контакты — никто."""
    hidden = {"contact_name": "Гость демо", "address": "Адрес скрыт", "comment": None}
    masked = {k: hidden.get(k, v) if v else None for k, v in details.items()}
    return f"{phone[:5]}•••••{phone[-2:]}", masked


async def recent_lead(
    session: AsyncSession, conversation_id: uuid.UUID, phone: str, items: list[dict[str, Any]]
) -> Lead | None:
    rows = await session.scalars(
        select(Lead)
        .where(
            Lead.conversation_id == conversation_id,
            Lead.contact_phone == phone,
            Lead.status.in_(OPEN_LEAD),
            Lead.created_at >= func.now() - REPEAT_WINDOW,
        )
        .order_by(Lead.created_at.desc())
        .with_for_update()
    )
    wanted = basket(items)
    return next((lead for lead in rows if basket(lead.items) == wanted), None)


async def save_lead(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    conversation_id: uuid.UUID,
    lines: list[Line],
    phone: str,
    details: dict[str, str | None],
    *,
    sandbox: bool = False,
) -> SavedLead:
    """Цены — из базы. Та же корзина с того же телефона за полчаса — та же заявка."""
    if sandbox and tenant_id == DEMO_TENANT_ID:
        phone, details = hide_contacts(phone, details)
    await session.scalar(
        select(Conversation.id)
        .where(Conversation.id == conversation_id)
        .with_for_update(key_share=True)
    )
    items: list[dict[str, Any]] = [
        {"sku": x.product.sku, "name": x.product.name, "qty": x.qty, "price": x.product.price}
        for x in lines
    ]
    given = {column: value for column, value in details.items() if value}
    lead = await recent_lead(session, conversation_id, phone, items)
    created = lead is None
    changed: list[str] = []
    if lead is None:
        lead = Lead(
            tenant_id=tenant_id,
            conversation_id=conversation_id,
            items=items,
            total_kzt=sum((x.product.price or 0) * x.qty for x in lines),
            contact_phone=phone,
            **given,
        )
        session.add(lead)
        if not sandbox:
            emit(session, "lead.created", lead)
    else:
        changed = sorted(k for k, v in given.items() if getattr(lead, k) != v)
        for column in changed:
            setattr(lead, column, given[column])
    await session.flush()
    return SavedLead(lead, lead.id, lead.total_kzt or 0, created, changed)


async def announce_lead(
    queue: Queue, tenant_id: uuid.UUID, saved: SavedLead, *, sandbox: bool = False
) -> None:
    """Кабинет, вебхук и сотрудники узнают о заявке; вызывать после фиксации транзакции."""
    if not saved.created and not saved.changed:
        return
    payload: dict[str, Any] = {"lead_id": str(saved.lead_id), "total_kzt": saved.total_kzt}
    if saved.created and not sandbox:
        await enqueue_leads(queue, tenant_id, "lead.created", [saved.lead_id])
    await poke(tenant_id)
    if sandbox:
        return
    if saved.created:
        await queue.enqueue(NOTIFY, str(tenant_id), "lead.created", payload)
    else:
        await queue.enqueue(
            NOTIFY, str(tenant_id), "lead.updated", {**payload, "fields": saved.changed}
        )
