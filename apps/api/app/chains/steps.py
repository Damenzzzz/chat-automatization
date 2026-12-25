import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import select

from app.automations.base import Context
from app.automations.outreach import REASON_TEXT, find_target, send_text
from app.marketing.sender import is_quiet_hours, next_allowed_time
from app.models import ChainStep, Tenant

SENT_KEY = "chain-sent:{}"
KEEP_SECONDS = 30 * 24 * 3600
# Эти причины владелец может снять сам: открыть диалог, снять паузу, дождаться ответа покупателя.
HOLD_REASONS = frozenset({"window_24h", "channel_paused", "dialog_with_manager"})
CLOSED = frozenset({"done", "skipped", "failed", "dismissed"})


def finish(
    step: ChainStep,
    status: str,
    now: datetime,
    *,
    summary: str | None = None,
    reason: str | None = None,
) -> None:
    step.status = status
    if summary is not None:
        step.summary = summary
    step.reason = reason
    step.updated_at = now
    if status in CLOSED:
        step.done_at = now


def to_owner(
    step: ChainStep,
    now: datetime,
    *,
    summary: str | None = None,
    reason: str | None = None,
    message: str | None = None,
    link: tuple[str, uuid.UUID] | None = None,
) -> None:
    finish(step, "needs_owner", now, summary=summary, reason=reason)
    if message is not None:
        step.message = message
    if link is not None:
        step.link_type, step.link_id = link


def conversation_of(step: ChainStep) -> uuid.UUID | None:
    value = (step.details or {}).get("conversation_id")
    return uuid.UUID(value) if value else None


async def deliver(ctx: Context, step: ChainStep, text: str, *, marketing: bool) -> str:
    """Отправляет текст шага покупателю и возвращает новый статус шага."""
    step.message = text
    if step.customer_id is None:
        finish(step, "skipped", ctx.now, reason="покупатель неизвестен")
        return step.status
    target = await find_target(
        ctx.session, step.customer_id, conversation_of(step), ctx.now, marketing=marketing
    )
    if target.reason is not None:
        reason = REASON_TEXT.get(target.reason, target.reason)
        if target.reason in HOLD_REASONS:
            to_owner(step, ctx.now, reason=reason)
        else:
            finish(step, "skipped", ctx.now, reason=reason)
        return step.status
    assert target.conversation is not None and target.customer is not None  # noqa: S101
    trace: dict[str, Any] = {"node": "chain", "chain": step.chain, "step": step.step}
    if step.decided_by:
        trace["user_id"] = str(step.decided_by)
    sent = await send_text(
        ctx.session,
        ctx.deps,
        target.conversation,
        target.customer.external_id,
        text,
        key=SENT_KEY.format(step.id),
        keep_seconds=KEEP_SECONDS,
        now=ctx.now,
        trace_step=trace,
        log_event="chain.send_failed",
    )
    if sent == "failed":
        finish(step, "failed", ctx.now, reason="канал не принял сообщение")
    else:
        finish(step, "done", ctx.now)
    return step.status


async def message_step(
    ctx: Context, step: ChainStep, text: str, *, mode: str, marketing: bool = True
) -> str:
    """Сообщение покупателю: одобрение владельца, тихие часы, пауза бота, окно 23 часа."""
    tenant = await ctx.session.scalar(select(Tenant))
    if mode == "approve":
        to_owner(step, ctx.now, message=text)
        return step.status
    if tenant is not None and tenant.bot_paused:
        to_owner(step, ctx.now, reason="бот на паузе", message=text)
        return step.status
    zone = tenant.timezone if tenant else None
    if is_quiet_hours(ctx.now, zone):
        step.due_at = next_allowed_time(ctx.now, zone)
        step.updated_at = ctx.now
        return step.status
    return await deliver(ctx, step, text, marketing=marketing)


def fill(template: str, **values: str | None) -> str:
    text = template
    for key, value in values.items():
        text = text.replace("{" + key + "}", value or "")
    return " ".join(text.split())


def localized(text: str, default: str, kazakh: str, lang: str | None) -> str:
    """Казахскому покупателю — казахский текст, если владелец не менял текст по умолчанию."""
    return kazakh if lang == "kk" and text == default else text
