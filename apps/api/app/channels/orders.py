"""Действия покупателя в чате на сайте: заказ с карточки, телефон для связи, оценка ответа."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.args import MAX_QTY
from app.auth.identity import normalize_phone
from app.channels.processor import open_conversation
from app.channels.types import ChannelConfig, IncomingMessage
from app.core.poke import poke
from app.core.queue import Queue
from app.db.session import tenant_session
from app.leads import NOTIFY, Line, announce_lead, lead_number, save_lead
from app.models import Channel, Conversation, Customer, Lead, Message, Product, Tenant


class OrderRejectedError(Exception):
    def __init__(self, code: str, **data: int | None) -> None:
        super().__init__(code)
        self.code = code
        self.data = data


class ContactFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")
    phone: str = Field(max_length=32)
    name: str = Field(default="", max_length=100)
    comment: str = Field(default="", max_length=500)

    @field_validator("phone")
    @classmethod
    def kazakh_phone(cls, value: str) -> str:
        return normalize_phone(value)


class OrderIn(ContactFields):
    product_id: uuid.UUID
    qty: int = Field(default=1, ge=1, le=MAX_QTY)
    price: int | None = None


class RatingIn(BaseModel):
    helpful: bool


class OrderOut(BaseModel):
    number: str
    total_kzt: int | None
    repeated: bool


@dataclass(frozen=True)
class Dialog:
    conversation: Conversation
    customer: Customer


async def _open(channel: ChannelConfig, customer_key: str, external_id: str) -> uuid.UUID:
    async with tenant_session(channel.tenant_id) as session:
        shop = await session.scalar(select(Tenant.status))
        current = await session.scalar(select(Channel.status).where(Channel.id == channel.id))
    if shop == "suspended" or current != "active":
        raise OrderRejectedError("shop_unavailable")
    return await open_conversation(
        channel,
        IncomingMessage(
            channel_id=channel.id,
            external_id=external_id,
            customer_external_id=customer_key,
            received_at=datetime.now(UTC),
        ),
    )


async def _lock(session: AsyncSession, conversation_id: uuid.UUID) -> Dialog:
    """Диалог под блокировкой: повтор той же формы дождётся первой и увидит её запись."""
    conversation = await session.scalar(
        select(Conversation)
        .where(Conversation.id == conversation_id)
        .with_for_update(key_share=True)
    )
    assert conversation is not None  # noqa: S101
    customer = await session.get(Customer, conversation.customer_id)
    assert customer is not None  # noqa: S101
    return Dialog(conversation, customer)


async def _earlier(session: AsyncSession, dialog: Dialog, external_id: str) -> Message | None:
    found: Message | None = await session.scalar(
        select(Message)
        .where(
            Message.conversation_id == dialog.conversation.id, Message.external_id == external_id
        )
        .limit(1)
    )
    return found


def _record(
    session: AsyncSession, dialog: Dialog, form: ContactFields, external_id: str, text: str
) -> Message:
    message = Message(
        tenant_id=dialog.conversation.tenant_id,
        conversation_id=dialog.conversation.id,
        role="customer",
        content=text,
        external_id=external_id,
    )
    session.add(message)
    dialog.conversation.last_message_at = func.now()
    dialog.customer.phone = dialog.customer.phone or form.phone
    dialog.customer.name = dialog.customer.name or form.name or None
    return message


def _answer(items: list[Any], lead_id: uuid.UUID, total: int, *, repeated: bool) -> OrderOut:
    priced = all(item.get("price") is not None for item in items)
    return OrderOut(
        number=lead_number(lead_id), total_kzt=total if priced else None, repeated=repeated
    )


async def place_order(
    channel: ChannelConfig, customer_key: str, form: OrderIn, queue: Queue
) -> OrderOut:
    external_id = f"{customer_key}:order:{form.id}"
    conversation_id = await _open(channel, customer_key, external_id)
    async with tenant_session(channel.tenant_id) as session:
        dialog = await _lock(session, conversation_id)
        earlier = await _earlier(session, dialog, external_id)
        if earlier is not None:
            lead = await session.get(Lead, uuid.UUID((earlier.trace or {})["lead_id"]))
            if lead is None:
                raise OrderRejectedError("product_unavailable")
            return _answer(lead.items, lead.id, lead.total_kzt or 0, repeated=True)
        product = await session.scalar(
            select(Product).where(Product.id == form.product_id, Product.is_active)
        )
        if product is None:
            raise OrderRejectedError("product_unavailable")
        line = Line(product, form.qty)
        if line.short:
            raise OrderRejectedError("not_enough_stock", stock=product.stock)
        if product.price != form.price:
            raise OrderRejectedError("price_changed", price=product.price)
        saved = await save_lead(
            session,
            channel.tenant_id,
            dialog.conversation.id,
            [line],
            form.phone,
            {"contact_name": form.name, "comment": form.comment},
        )
        text = f"Заказ с карточки товара: «{product.name}» × {form.qty}."
        if form.comment:
            text += f"\nКомментарий: {form.comment}"
        message = _record(session, dialog, form, external_id, text)
        message.trace = {"lead_id": str(saved.lead_id)}
        answer = _answer(
            saved.lead.items, saved.lead_id, saved.total_kzt, repeated=not saved.created
        )
    await announce_lead(queue, channel.tenant_id, saved)
    await poke(channel.tenant_id)
    return answer


async def leave_contact(
    channel: ChannelConfig, customer_key: str, form: ContactFields, queue: Queue
) -> None:
    """Телефон для связи — ждущий диалог, а не заявка: товара и суммы ещё нет."""
    external_id = f"{customer_key}:contact:{form.id}"
    conversation_id = await _open(channel, customer_key, external_id)
    async with tenant_session(channel.tenant_id) as session:
        dialog = await _lock(session, conversation_id)
        if await _earlier(session, dialog, external_id) is not None:
            return
        who = ", ".join(part for part in (form.phone, form.name) if part)
        text = f"Просит связаться: {who}."
        if form.comment:
            text += f"\nВопрос: {form.comment}"
        _record(session, dialog, form, external_id, text)
        dialog.conversation.mode = "human"
    await poke(channel.tenant_id)
    await queue.enqueue(
        NOTIFY,
        str(channel.tenant_id),
        "customer_message",
        {"conversation_id": str(conversation_id), "channel": channel.type},
    )


async def rate_dialog(channel: ChannelConfig, customer_key: str, *, helpful: bool) -> bool:
    async with tenant_session(channel.tenant_id) as session:
        conversation = await session.scalar(
            select(Conversation)
            .join(Customer, Customer.id == Conversation.customer_id)
            .where(
                Customer.channel == channel.type,
                Customer.external_id == customer_key,
                Conversation.channel_id == channel.id,
                Conversation.sandbox.is_(False),
                select(Message.id)
                .where(
                    Message.conversation_id == Conversation.id,
                    Message.role.in_(("bot", "manager")),
                )
                .exists(),
            )
            .order_by(Conversation.created_at.desc())
            .limit(1)
            .with_for_update(key_share=True, of=Conversation)
        )
        if conversation is None:
            return False
        conversation.helpful = helpful
        conversation.rated_at = func.now()
    await poke(channel.tenant_id)
    return True
