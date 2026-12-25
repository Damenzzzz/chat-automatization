import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

import structlog
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import Deps
from app.channels.types import ChannelError, OutgoingMessage
from app.core.poke import poke
from app.marketing.audience import SkipReason, check_recipient_at_send
from app.models import Conversation, Customer, Message

log = structlog.get_logger()

Sent = Literal["sent", "failed", "duplicate"]
REASON_TEXT: dict[str, str] = {
    "opt_out": "покупатель отказался от рассылок",
    "web_channel": "сайт: написать первым нельзя",
    "channel_unavailable": "канал недоступен",
    "channel_paused": "канал на паузе",
    "dialog_with_manager": "диалог у менеджера",
    "window_24h": "окно закрыто",
}


@dataclass
class Target:
    reason: SkipReason | None
    customer: Customer | None
    conversation: Conversation | None


async def find_target(
    session: AsyncSession,
    customer_id: uuid.UUID,
    conversation_id: uuid.UUID | None,
    now: datetime,
    *,
    marketing: bool = True,
) -> Target:
    """Куда и можно ли написать покупателю: окно 23 часа, канал, режим диалога, отказ."""
    reason, customer, conversation, _, _ = await check_recipient_at_send(
        session, customer_id, conversation_id, now, honor_opt_out=marketing
    )
    return Target(reason, customer, conversation)


async def send_text(
    session: AsyncSession,
    deps: Deps,
    conversation: Conversation,
    external_id: str,
    body: str,
    *,
    key: str,
    keep_seconds: int,
    now: datetime,
    trace_step: dict[str, Any],
    log_event: str,
) -> Sent:
    """Отправляет текст в диалог. Отметка в Redis переживает откат: дважды не уйдёт."""
    if not await deps.redis.set(key, "1", nx=True, ex=keep_seconds):
        return "duplicate"
    assert conversation.channel_id is not None  # noqa: S101
    try:
        await deps.outbound.send(conversation.channel_id, external_id, OutgoingMessage(text=body))
    except ChannelError as exc:
        await deps.redis.delete(key)
        log.warning(log_event, conversation_id=str(conversation.id), error=str(exc))
        return "failed"
    session.add(
        Message(
            tenant_id=conversation.tenant_id,
            conversation_id=conversation.id,
            role="bot",
            content=body,
            trace={"steps": [trace_step]},
        )
    )
    conversation.last_message_at = now
    await session.flush()
    # Сообщение уже ушло: сбой уведомления кабинета или памяти бота не должен его откатить.
    try:
        await poke(conversation.tenant_id)
        if deps.remember is not None:
            await deps.remember(conversation.id, body)
    except Exception:
        log.exception("outreach.after_send_failed", conversation_id=str(conversation.id))
    return "sent"
