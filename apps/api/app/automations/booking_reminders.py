from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

import structlog
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.analytics.period import shop_timezone
from app.automations.base import Context, Outcome, Preview, PreviewItem, Service, plural
from app.channels.types import ChannelError, OutgoingMessage
from app.core.poke import poke
from app.marketing.audience import SkipReason, evaluate_skip_reason
from app.marketing.sender import is_quiet_hours
from app.models import Appointment, Channel, Conversation, Customer, Message, Staff, Tenant

log = structlog.get_logger()

DAY = timedelta(hours=24)
SENT_KEY = "booking-reminded:{}:{}"
KEEP_SECONDS = 3 * 24 * 3600
BATCH = 50
Kind = Literal["day", "soon"]
SKIP_TEXT: dict[str, str] = {
    "web_channel": "сайт: написать первым нельзя",
    "channel_unavailable": "канал недоступен",
    "channel_paused": "канал на паузе",
    "dialog_with_manager": "диалог у менеджера",
    "window_24h": "покупатель не писал больше суток",
}


class BookingReminderSettings(BaseModel):
    day_before: bool = True
    hours_before: int = Field(default=2, ge=0, le=12)


@dataclass
class Due:
    appointment: Appointment
    kind: Kind
    staff: str
    customer: Customer
    conversation: Conversation
    channel: Channel | None
    last_customer_at: datetime | None


def reminder_kind(
    appointment: Appointment, settings: BookingReminderSettings, now: datetime
) -> Kind | None:
    """Какое напоминание пора отправить: каждое — один раз на запись."""
    left = appointment.starts_at - now
    if left <= timedelta():
        return None
    soon = timedelta(hours=settings.hours_before)
    if settings.hours_before and left <= soon and appointment.reminded_soon_at is None:
        return "soon" if appointment.starts_at - appointment.created_at > soon else None
    if (
        settings.day_before
        and left <= DAY
        and appointment.reminded_day_at is None
        and appointment.reminded_soon_at is None
        and appointment.starts_at - appointment.created_at > DAY
    ):
        return "day"
    return None


def when_text(moment: datetime, now: datetime, zone: ZoneInfo, lang: str | None) -> str:
    local, today = moment.astimezone(zone), now.astimezone(zone).date()
    kk = lang == "kk"
    if local.date() == today:
        day = "бүгін" if kk else "сегодня"
    elif local.date() == today + timedelta(days=1):
        day = "ертең" if kk else "завтра"
    else:
        day = f"{local:%d.%m}"
    return f"{day} сағат {local:%H:%M}-де" if kk else f"{day} в {local:%H:%M}"


def reminder_text(due: Due, now: datetime, zone: ZoneInfo) -> str:
    lang = due.customer.lang
    name = due.appointment.customer_name or due.customer.name
    when = when_text(due.appointment.starts_at, now, zone, lang)
    service = due.appointment.service_name or ""
    if lang == "kk":
        hello = "Сәлеметсіз бе" + (f", {name}" if name else "") + "!"
        body = f"{hello} Жазылуыңызды еске саламыз: {when}, {service}, шебер {due.staff}."
        return body + " Жоспарыңыз өзгерсе, бізге жазыңыз."
    hello = "Здравствуйте" + (f", {name}" if name else "") + "!"
    body = f"{hello} Напоминаем о записи {when}: {service}, мастер {due.staff}."
    return body + " Если планы изменились, напишите нам."


def skip_reason(due: Due, now: datetime) -> SkipReason | None:
    channel = due.channel
    return evaluate_skip_reason(
        marketing_opt_out=False,
        customer_channel=due.customer.channel,
        channel_type=channel.type if channel else None,
        channel_status=channel.status if channel else None,
        channel_paused=channel.paused if channel else None,
        conversation_mode=due.conversation.mode,
        last_customer_at=due.last_customer_at,
        now=now,
    )


async def due_reminders(ctx: Context, settings: BookingReminderSettings) -> list[Due]:
    last_customer_at = (
        select(func.max(Message.created_at))
        .where(Message.conversation_id == Conversation.id, Message.role == "customer")
        .scalar_subquery()
    )
    rows = await ctx.session.execute(
        select(Appointment, Staff.name, Customer, Conversation, Channel, last_customer_at)
        .join(Staff, Staff.id == Appointment.staff_id)
        .join(Conversation, Conversation.id == Appointment.conversation_id)
        .join(Customer, Customer.id == Conversation.customer_id)
        .outerjoin(Channel, Channel.id == Conversation.channel_id)
        .where(
            Appointment.status == "booked",
            Conversation.sandbox.is_(False),
            Appointment.starts_at > ctx.now,
            Appointment.starts_at <= ctx.now + DAY,
        )
        .order_by(Appointment.starts_at)
        .limit(BATCH)
    )
    found = []
    for appointment, staff, customer, conversation, channel, last_at in rows:
        kind = reminder_kind(appointment, settings, ctx.now)
        if kind is not None:
            found.append(Due(appointment, kind, staff, customer, conversation, channel, last_at))
    return found


def reminders(count: int) -> str:
    return f"{count} {plural(count, 'напоминание', 'напоминания', 'напоминаний')}"


class BookingReminders(Service[BookingReminderSettings]):
    kind = "booking_reminders"
    title = "Напоминания о записи"
    description = (
        "Бот напоминает клиенту о визите за сутки и за несколько часов. В WhatsApp и Instagram"
        " — только если клиент писал за последние сутки; ночью не пишем."
    )
    default_enabled = True
    settings_model = BookingReminderSettings

    async def preview(self, ctx: Context, settings: BookingReminderSettings) -> Preview:
        zone = shop_timezone(await ctx.session.scalar(select(Tenant.timezone)))
        items = []
        for due in await due_reminders(ctx, settings):
            reason = skip_reason(due, ctx.now)
            local = due.appointment.starts_at.astimezone(zone)
            items.append(
                PreviewItem(
                    title=f"{due.appointment.service_name or 'Запись'}, {local:%d.%m %H:%M}",
                    detail=SKIP_TEXT.get(reason, reason) if reason else "отправим",
                    href="/schedule",
                )
            )
        return Preview(
            summary=f"Сейчас пора отправить: {reminders(len(items))}. О каждой записи напоминаем"
            " за сутки и за несколько часов, каждое — один раз.",
            items=items[:15],
        )

    async def run(self, ctx: Context, settings: BookingReminderSettings) -> Outcome:
        tenant = await ctx.session.scalar(select(Tenant))
        if tenant is None or tenant.bot_paused:
            return Outcome("empty", "Бот на паузе — клиентам не пишем")
        if is_quiet_hours(ctx.now, tenant.timezone):
            return Outcome("empty", "Тихие часы — клиентам не пишем")
        zone = shop_timezone(tenant.timezone)
        details: dict[str, Any] = {"sent": 0, "skipped": 0, "failed": 0}
        for due in await due_reminders(ctx, settings):
            if skip_reason(due, ctx.now):
                details["skipped"] += 1
                continue
            details[await self.deliver(ctx, due, zone)] += 1
        if not details["sent"]:
            return Outcome("empty", "Напоминать о записи некому", details)
        return Outcome("ok", f"Отправлено {reminders(details['sent'])} о записи", details)

    async def deliver(self, ctx: Context, due: Due, zone: ZoneInfo) -> str:
        appointment, conversation = due.appointment, due.conversation
        key = SENT_KEY.format(due.kind, appointment.id)
        if not await ctx.deps.redis.set(key, "1", nx=True, ex=KEEP_SECONDS):
            return "skipped"
        body = reminder_text(due, ctx.now, zone)
        assert conversation.channel_id is not None  # noqa: S101
        try:
            await ctx.deps.outbound.send(
                conversation.channel_id, due.customer.external_id, OutgoingMessage(text=body)
            )
        except ChannelError as exc:
            await ctx.deps.redis.delete(key)
            log.warning(
                "booking.reminder_failed", appointment_id=str(appointment.id), error=str(exc)
            )
            return "failed"
        if due.kind == "soon":
            appointment.reminded_soon_at = ctx.now
        else:
            appointment.reminded_day_at = ctx.now
        ctx.session.add(
            Message(
                tenant_id=ctx.tenant_id,
                conversation_id=conversation.id,
                role="bot",
                content=body,
                trace={"steps": [{"node": "booking_reminder", "kind": due.kind}]},
            )
        )
        conversation.last_message_at = ctx.now
        await ctx.session.flush()
        try:
            await poke(ctx.tenant_id)
            if ctx.deps.remember is not None:
                await ctx.deps.remember(conversation.id, body)
        except Exception:
            log.exception("booking.reminder_after_send_failed", appointment_id=str(appointment.id))
        return "sent"
