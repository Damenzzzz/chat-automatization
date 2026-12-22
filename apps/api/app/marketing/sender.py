import asyncio
import uuid
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Any, Literal

import structlog
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics.period import shop_timezone
from app.channels.outbound import Outbound
from app.channels.types import ChannelError, OutgoingMessage, TemplateMessage
from app.core.poke import poke
from app.core.queue import Queue
from app.db.session import get_sessionmaker, tenant_session
from app.marketing.audience import check_recipient_at_send
from app.marketing.templates import approved_template, render_template_text, template_message
from app.marketing.text import render_campaign_message
from app.models import (
    Campaign,
    CampaignRecipient,
    Conversation,
    Customer,
    Message,
    MessageTemplate,
    Tenant,
)

log = structlog.get_logger()

SEND_CAMPAIGN = "send_campaign"
QUIET_START = 21
QUIET_END = 9
BATCH_SIZE = 50
SEND_DELAY_SECONDS = 0.25
LEASE_SECONDS = 120
STALLED_MINUTES = 10
# Коды ошибок Graph API при отправке: причина получателя и новый статус шаблона.
META_SEND_ERRORS: dict[int, tuple[str, str | None]] = {
    131047: ("window_24h", None),
    131049: ("meta_limit", None),
    131050: ("opt_out", None),
    132001: ("template_unavailable", None),
    132015: ("template_unavailable", "paused"),
    132016: ("template_unavailable", "disabled"),
}

RememberFn = Callable[[uuid.UUID, str], Awaitable[None]]
NowFn = Callable[[], datetime]
SendOutcome = Literal[
    "done", "cancelled", "deferred_quiet_hours", "deferred", "stopped", "continued"
]


@dataclass(frozen=True)
class SenderDeps:
    redis: Any
    outbound: Outbound
    queue: Queue
    remember: RememberFn | None = None
    delay_seconds: float = SEND_DELAY_SECONDS
    batch_size: int = BATCH_SIZE
    now: NowFn | None = None


@dataclass(frozen=True)
class _Claimed:
    recipient_id: uuid.UUID
    conversation_id: uuid.UUID
    channel_id: uuid.UUID
    external_id: str
    rendered_text: str
    customer_id: uuid.UUID
    template: TemplateMessage | None = None
    template_id: uuid.UUID | None = None


def lease_key(recipient_id: uuid.UUID) -> str:
    return f"campaign:sending:{recipient_id}"


def is_quiet_hours(now: datetime, tz_name: str | None) -> bool:
    hour = now.astimezone(shop_timezone(tz_name)).hour
    return hour >= QUIET_START or hour < QUIET_END


def next_allowed_time(now: datetime, tz_name: str | None) -> datetime:
    zone = shop_timezone(tz_name)
    local = now.astimezone(zone)
    if local.hour >= QUIET_START:
        target_day = local.date() + timedelta(days=1)
        return datetime.combine(target_day, time(QUIET_END, 0), tzinfo=zone).astimezone(UTC)
    if local.hour < QUIET_END:
        return datetime.combine(local.date(), time(QUIET_END, 0), tzinfo=zone).astimezone(UTC)
    return now.astimezone(UTC)


async def _reconcile_abandoned(
    session: AsyncSession, redis: Any, campaign_id: uuid.UUID, now: datetime
) -> int:
    stale_rows = list(
        await session.scalars(
            select(CampaignRecipient)
            .where(
                CampaignRecipient.campaign_id == campaign_id,
                CampaignRecipient.status == "sending",
            )
            .with_for_update(skip_locked=True)
        )
    )
    marked = 0
    for row in stale_rows:
        if not await redis.exists(lease_key(row.id)):
            row.status = "failed"
            row.reason = "uncertain"
            row.sent_at = now
            row.updated_at = now
            marked += 1
    return marked


async def _cancel_pending(session: AsyncSession, campaign_id: uuid.UUID, reason: str) -> None:
    await session.execute(
        update(CampaignRecipient)
        .where(
            CampaignRecipient.campaign_id == campaign_id,
            CampaignRecipient.status == "pending",
        )
        .values(status="skipped", reason=reason, updated_at=func.now())
    )


async def _finalize_if_complete(session: AsyncSession, campaign: Campaign, now: datetime) -> bool:
    remaining = await session.scalar(
        select(func.count())
        .select_from(CampaignRecipient)
        .where(
            CampaignRecipient.campaign_id == campaign.id,
            CampaignRecipient.status.in_(("pending", "sending")),
        )
    )
    if not remaining:
        campaign.status = "done"
        campaign.sent_at = campaign.sent_at or now
        campaign.updated_at = now
        return True
    return False


async def process_campaign(
    tenant_id: uuid.UUID,
    campaign_id: uuid.UUID,
    deps: SenderDeps,
) -> SendOutcome:
    clock = deps.now or (lambda: datetime.now(UTC))
    processed = 0

    while processed < deps.batch_size:
        now = clock()
        claimed: _Claimed | None = None
        defer_until: datetime | None = None
        stop_result: SendOutcome | None = None

        async with tenant_session(tenant_id) as session:
            campaign = await session.get(Campaign, campaign_id)
            if campaign is None or campaign.status in ("draft", "done"):
                return "stopped"

            tenant = await session.get(Tenant, tenant_id)
            if tenant is None or tenant.status == "suspended":
                await _cancel_pending(session, campaign_id, "shop_suspended")
                campaign.status = "cancelled"
                campaign.updated_at = now
                return "cancelled"

            if campaign.status == "cancelled":
                await _cancel_pending(session, campaign_id, "cancelled")
                return "cancelled"

            await _reconcile_abandoned(session, deps.redis, campaign_id, now)

            if (
                campaign.status == "scheduled"
                and campaign.scheduled_at is not None
                and campaign.scheduled_at > now
            ):
                return "deferred"

            if is_quiet_hours(now, tenant.timezone):
                defer_until = next_allowed_time(now, tenant.timezone)
                campaign.status = "scheduled"
                campaign.scheduled_at = defer_until
                campaign.updated_at = now
                stop_result = "deferred_quiet_hours"
            else:
                if campaign.status == "scheduled":
                    campaign.status = "sending"
                    campaign.sent_at = campaign.sent_at or now
                    campaign.updated_at = now

                recipient = await session.scalar(
                    select(CampaignRecipient)
                    .where(
                        CampaignRecipient.campaign_id == campaign_id,
                        CampaignRecipient.status == "pending",
                    )
                    .order_by(CampaignRecipient.created_at.asc(), CampaignRecipient.id.asc())
                    .limit(1)
                    .with_for_update(skip_locked=True)
                )
                if recipient is None:
                    await _finalize_if_complete(session, campaign, now)
                    stop_result = "done"
                else:
                    template = await approved_template(session, campaign.template_id)
                    (
                        skip_reason,
                        customer,
                        conversation,
                        channel,
                        via_template,
                    ) = await check_recipient_at_send(
                        session,
                        recipient.customer_id,
                        recipient.conversation_id,
                        now,
                        template.channel_id if template else None,
                    )
                    if (
                        skip_reason is not None
                        or customer is None
                        or conversation is None
                        or channel is None
                    ):
                        recipient.status = "skipped"
                        recipient.reason = skip_reason or "channel_unavailable"
                        recipient.sent_at = now
                        recipient.updated_at = now
                        processed += 1
                    else:
                        await deps.redis.set(lease_key(recipient.id), "1", ex=LEASE_SECONDS)
                        recipient.status = "sending"
                        recipient.conversation_id = conversation.id
                        recipient.channel_id = channel.id
                        recipient.channel = channel.type
                        recipient.updated_at = now
                        if via_template and template is not None:
                            recipient.via = "template"
                            claimed = _Claimed(
                                recipient_id=recipient.id,
                                conversation_id=conversation.id,
                                channel_id=channel.id,
                                external_id=customer.external_id,
                                rendered_text=render_template_text(template, customer.name),
                                customer_id=customer.id,
                                template=template_message(template, customer.name),
                                template_id=template.id,
                            )
                        else:
                            recipient.via = "text"
                            claimed = _Claimed(
                                recipient_id=recipient.id,
                                conversation_id=conversation.id,
                                channel_id=channel.id,
                                external_id=customer.external_id,
                                rendered_text=render_campaign_message(
                                    campaign.body,
                                    customer.name,
                                    campaign_lang=campaign.lang,
                                    customer_lang=customer.lang,
                                ),
                                customer_id=customer.id,
                            )

        if stop_result == "deferred_quiet_hours" and defer_until is not None:
            delay = max(1.0, (defer_until - now).total_seconds())
            await deps.queue.enqueue(
                SEND_CAMPAIGN,
                str(tenant_id),
                str(campaign_id),
                job_id=f"campaign:{campaign_id}:{int(defer_until.timestamp())}",
                defer_by=delay,
            )
            log.info(
                "campaign.deferred_quiet_hours",
                tenant_id=str(tenant_id),
                campaign_id=str(campaign_id),
            )
            return "deferred_quiet_hours"

        if stop_result is not None:
            return stop_result

        if claimed is None:
            continue

        delivery: Literal["sent", "failed", "uncertain"]
        fail_reason = "send_failed"
        template_status: str | None = None
        try:
            try:
                if claimed.template is not None:
                    await deps.outbound.send_template(
                        claimed.channel_id, claimed.external_id, claimed.template
                    )
                else:
                    await deps.outbound.send(
                        claimed.channel_id,
                        claimed.external_id,
                        OutgoingMessage(text=claimed.rendered_text),
                    )
                delivery = "sent"
            except ChannelError as exc:
                code = getattr(exc, "code", None)
                fail_reason, template_status = META_SEND_ERRORS.get(
                    code if isinstance(code, int) else 0, ("send_failed", None)
                )
                log.warning(
                    "campaign.send_failed",
                    campaign_id=str(campaign_id),
                    recipient_id=str(claimed.recipient_id),
                    error=str(exc),
                )
                delivery = "failed"
            except Exception:
                log.exception(
                    "campaign.send_uncertain",
                    campaign_id=str(campaign_id),
                    recipient_id=str(claimed.recipient_id),
                )
                delivery = "uncertain"

            finish_at = clock()
            async with tenant_session(tenant_id) as session:
                row = await session.get(CampaignRecipient, claimed.recipient_id)
                if row is not None:
                    row.sent_at = finish_at
                    row.updated_at = finish_at
                    if delivery == "sent":
                        row.status = "sent"
                        row.reason = None
                        session.add(
                            Message(
                                tenant_id=tenant_id,
                                conversation_id=claimed.conversation_id,
                                role="bot",
                                content=claimed.rendered_text,
                                trace={
                                    "steps": [
                                        {
                                            "node": "campaign",
                                            "campaign_id": str(campaign_id),
                                            "delivered": True,
                                        }
                                    ]
                                },
                            )
                        )
                        await session.execute(
                            update(Conversation)
                            .where(Conversation.id == claimed.conversation_id)
                            .values(last_message_at=finish_at)
                        )
                    elif delivery == "failed":
                        row.status = "failed"
                        row.reason = fail_reason
                        if fail_reason == "opt_out":
                            await session.execute(
                                update(Customer)
                                .where(
                                    Customer.id == claimed.customer_id,
                                    Customer.marketing_opt_out.is_(False),
                                )
                                .values(marketing_opt_out=True, marketing_opt_out_at=finish_at)
                            )
                        if template_status and claimed.template_id:
                            await session.execute(
                                update(MessageTemplate)
                                .where(MessageTemplate.id == claimed.template_id)
                                .values(status=template_status, updated_at=finish_at)
                            )
                    else:
                        row.status = "failed"
                        row.reason = "uncertain"
        finally:
            with suppress(Exception):
                await deps.redis.delete(lease_key(claimed.recipient_id))

        if delivery == "sent":
            try:
                await poke(tenant_id)
                if deps.remember is not None:
                    await deps.remember(claimed.conversation_id, claimed.rendered_text)
            except Exception:
                log.exception(
                    "campaign.after_send_failed",
                    campaign_id=str(campaign_id),
                    conversation_id=str(claimed.conversation_id),
                )

        processed += 1
        if deps.delay_seconds > 0 and processed < deps.batch_size:
            await asyncio.sleep(deps.delay_seconds)

    has_more = False
    async with tenant_session(tenant_id) as session:
        campaign = await session.get(Campaign, campaign_id)
        if (
            campaign is not None
            and campaign.status == "sending"
            and not await _finalize_if_complete(session, campaign, clock())
        ):
            has_more = True
    if has_more:
        await deps.queue.enqueue(SEND_CAMPAIGN, str(tenant_id), str(campaign_id), defer_by=1.0)
        return "continued"
    return "done"


async def resume_stalled_campaigns(queue: Queue) -> int:
    """Повторный запуск безопасен: получателя закрепляет база, второй раз ему не напишут."""
    async with get_sessionmaker()() as session:
        rows = await session.execute(
            text("SELECT tenant_id, campaign_id FROM stalled_campaigns(:minutes)"),
            {"minutes": STALLED_MINUTES},
        )
        stalled = [(str(row.tenant_id), str(row.campaign_id)) for row in rows]
    for tenant_id, campaign_id in stalled:
        await queue.enqueue(
            SEND_CAMPAIGN, tenant_id, campaign_id, job_id=f"campaign:{campaign_id}:resume"
        )
    if stalled:
        log.warning("campaign.resumed", count=len(stalled))
    return len(stalled)
