import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import case, func, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.customers import clean_tags
from app.demo.activity import DEMO_PREFIX
from app.models import Channel, Conversation, Customer, Lead, Message

ChannelKind = Literal["telegram", "whatsapp", "instagram", "web"]
SkipReason = Literal[
    "opt_out",
    "web_channel",
    "channel_unavailable",
    "channel_paused",
    "dialog_with_manager",
    "window_24h",
]
WINDOW_24H = timedelta(hours=23)
WINDOW_CHANNELS = frozenset({"whatsapp", "instagram"})
SANDBOX_PREFIX = "sandbox:"


class AudienceFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tags: list[str] = Field(default_factory=list, max_length=20)
    channels: list[ChannelKind] = Field(default_factory=list, max_length=4)
    last_contact_min_days: int | None = Field(default=None, ge=0, le=3650)
    last_contact_max_days: int | None = Field(default=None, ge=0, le=3650)
    has_leads: bool | None = None

    @field_validator("tags")
    @classmethod
    def normalize_tags(cls, value: list[str]) -> list[str]:
        return clean_tags(value)

    @field_validator("channels")
    @classmethod
    def unique_channels(cls, value: list[ChannelKind]) -> list[ChannelKind]:
        return list(dict.fromkeys(value))

    @model_validator(mode="after")
    def validate_days_range(self) -> "AudienceFilter":
        if (
            self.last_contact_min_days is not None
            and self.last_contact_max_days is not None
            and self.last_contact_min_days > self.last_contact_max_days
        ):
            raise ValueError("audience_filter_invalid")
        return self


@dataclass(frozen=True)
class Candidate:
    customer_id: uuid.UUID
    customer_name: str | None
    customer_lang: str | None
    external_id: str
    channel: str
    conversation_id: uuid.UUID
    channel_id: uuid.UUID | None
    last_customer_at: datetime
    skip_reason: SkipReason | None
    via_template: bool = False
    template_reachable: bool = False


class AudiencePreview(BaseModel):
    total_matched: int
    eligible: int
    skipped: int
    skip_reasons: dict[str, int]
    by_channel: dict[str, int]
    sample_customer_name: str | None
    via_template: int = 0
    template_reachable: int = 0


def evaluate_skip_reason(
    *,
    marketing_opt_out: bool,
    customer_channel: str,
    channel_type: str | None,
    channel_status: str | None,
    channel_paused: bool | None,
    conversation_mode: str,
    last_customer_at: datetime | None,
    now: datetime,
    template_ready: bool = False,
) -> SkipReason | None:
    if marketing_opt_out:
        return "opt_out"
    effective_channel = channel_type or customer_channel
    if effective_channel == "web":
        return "web_channel"
    if channel_status != "active":
        return "channel_unavailable"
    if channel_paused:
        return "channel_paused"
    if conversation_mode != "bot":
        return "dialog_with_manager"
    if effective_channel in WINDOW_CHANNELS and outside_window(last_customer_at, now):
        if template_ready and effective_channel == "whatsapp":
            return None
        return "window_24h"
    return None


def outside_window(last_customer_at: datetime | None, now: datetime) -> bool:
    return last_customer_at is None or last_customer_at <= now - WINDOW_24H


def needs_template(
    channel_type: str | None, last_customer_at: datetime | None, now: datetime
) -> bool:
    return channel_type == "whatsapp" and outside_window(last_customer_at, now)


async def select_candidates(
    db: AsyncSession,
    flt: AudienceFilter,
    now: datetime,
    template_channel_id: uuid.UUID | None = None,
) -> list[Candidate]:
    customer_msgs = (
        select(
            Conversation.customer_id.label("customer_id"),
            func.max(Message.created_at).label("last_customer_at"),
        )
        .join(Conversation, Conversation.id == Message.conversation_id)
        .where(Conversation.sandbox.is_(False), Message.role == "customer")
        .group_by(Conversation.customer_id)
        .subquery()
    )
    latest_conv = (
        select(
            Conversation.id.label("id"),
            Conversation.channel_id.label("channel_id"),
            Conversation.mode.label("mode"),
        )
        .where(Conversation.customer_id == Customer.id, Conversation.sandbox.is_(False))
        .order_by(
            case((Conversation.status == "open", 0), else_=1),
            Conversation.last_message_at.desc().nulls_last(),
            Conversation.created_at.desc(),
        )
        .limit(1)
        .lateral("latest_conv")
    )
    has_lead = (
        select(Lead.id)
        .join(Conversation, Conversation.id == Lead.conversation_id)
        .where(Conversation.customer_id == Customer.id, Conversation.sandbox.is_(False))
        .exists()
    )
    query = (
        select(
            Customer.id,
            Customer.name,
            Customer.lang,
            Customer.external_id,
            Customer.channel,
            Customer.marketing_opt_out,
            latest_conv.c.id,
            latest_conv.c.channel_id,
            latest_conv.c.mode,
            Channel.type,
            Channel.status,
            Channel.paused,
            customer_msgs.c.last_customer_at,
        )
        .join(customer_msgs, customer_msgs.c.customer_id == Customer.id)
        .join(latest_conv, true())
        .outerjoin(Channel, Channel.id == latest_conv.c.channel_id)
        .where(
            ~Customer.external_id.startswith(DEMO_PREFIX),
            ~Customer.external_id.startswith(SANDBOX_PREFIX),
        )
    )
    if flt.tags:
        query = query.where(Customer.tags.overlap(flt.tags))
    if flt.channels:
        query = query.where(Customer.channel.in_(flt.channels))
    if flt.last_contact_min_days is not None:
        query = query.where(
            customer_msgs.c.last_customer_at <= now - timedelta(days=flt.last_contact_min_days)
        )
    if flt.last_contact_max_days is not None:
        query = query.where(
            customer_msgs.c.last_customer_at >= now - timedelta(days=flt.last_contact_max_days)
        )
    if flt.has_leads is True:
        query = query.where(has_lead)
    elif flt.has_leads is False:
        query = query.where(~has_lead)

    rows = (
        await db.execute(query.order_by(customer_msgs.c.last_customer_at.desc(), Customer.id.asc()))
    ).all()

    candidates: list[Candidate] = []
    for row in rows:
        (
            customer_id,
            customer_name,
            customer_lang,
            external_id,
            customer_channel,
            opt_out,
            conv_id,
            channel_id,
            conv_mode,
            channel_type,
            channel_status,
            channel_paused,
            last_customer_at,
        ) = row
        reason = evaluate_skip_reason(
            marketing_opt_out=bool(opt_out),
            customer_channel=customer_channel,
            channel_type=channel_type,
            channel_status=channel_status,
            channel_paused=channel_paused,
            conversation_mode=conv_mode,
            last_customer_at=last_customer_at,
            now=now,
            template_ready=template_channel_id is not None and channel_id == template_channel_id,
        )
        effective = channel_type or customer_channel
        template_case = needs_template(effective, last_customer_at, now)
        candidates.append(
            Candidate(
                customer_id=customer_id,
                customer_name=customer_name,
                customer_lang=customer_lang,
                external_id=external_id,
                channel=channel_type or customer_channel,
                conversation_id=conv_id,
                channel_id=channel_id,
                last_customer_at=last_customer_at,
                skip_reason=reason,
                via_template=reason is None and template_case,
                template_reachable=template_case and reason in (None, "window_24h"),
            )
        )
    return candidates


def summarize_candidates(candidates: list[Candidate]) -> AudiencePreview:
    reasons: Counter[str] = Counter()
    by_channel: Counter[str] = Counter()
    sample_name: str | None = None
    eligible = 0
    via_template = 0
    template_reachable = 0
    for candidate in candidates:
        via_template += candidate.via_template
        template_reachable += candidate.template_reachable
        if candidate.skip_reason is None:
            eligible += 1
            by_channel[candidate.channel] += 1
            if sample_name is None and candidate.customer_name:
                sample_name = candidate.customer_name
        else:
            reasons[candidate.skip_reason] += 1
    return AudiencePreview(
        total_matched=len(candidates),
        eligible=eligible,
        skipped=len(candidates) - eligible,
        skip_reasons=dict(reasons),
        by_channel=dict(by_channel),
        sample_customer_name=sample_name,
        via_template=via_template,
        template_reachable=template_reachable,
    )


async def check_recipient_at_send(
    db: AsyncSession,
    customer_id: uuid.UUID,
    conversation_id: uuid.UUID | None,
    now: datetime,
    template_channel_id: uuid.UUID | None = None,
    honor_opt_out: bool = True,
) -> tuple[SkipReason | None, Customer | None, Conversation | None, Channel | None, bool]:
    customer = await db.get(Customer, customer_id)
    if customer is None or customer.external_id.startswith((DEMO_PREFIX, SANDBOX_PREFIX)):
        return "channel_unavailable", None, None, None, False

    conversation = await db.get(Conversation, conversation_id) if conversation_id else None
    if conversation is None or conversation.sandbox or conversation.customer_id != customer_id:
        conversation = await db.scalar(
            select(Conversation)
            .where(Conversation.customer_id == customer_id, Conversation.sandbox.is_(False))
            .order_by(
                case((Conversation.status == "open", 0), else_=1),
                Conversation.last_message_at.desc().nulls_last(),
                Conversation.created_at.desc(),
            )
            .limit(1)
        )
    if conversation is None:
        return "channel_unavailable", customer, None, None, False

    channel = await db.get(Channel, conversation.channel_id) if conversation.channel_id else None
    last_customer_at = await db.scalar(
        select(func.max(Message.created_at))
        .join(Conversation, Conversation.id == Message.conversation_id)
        .where(
            Conversation.customer_id == customer_id,
            Conversation.sandbox.is_(False),
            Message.role == "customer",
        )
    )
    if last_customer_at is None:
        return "channel_unavailable", customer, conversation, channel, False

    reason = evaluate_skip_reason(
        marketing_opt_out=honor_opt_out and bool(customer.marketing_opt_out),
        customer_channel=customer.channel,
        channel_type=channel.type if channel else None,
        channel_status=channel.status if channel else None,
        channel_paused=channel.paused if channel else None,
        conversation_mode=conversation.mode,
        last_customer_at=last_customer_at,
        now=now,
        template_ready=channel is not None and channel.id == template_channel_id,
    )
    channel_type = channel.type if channel else customer.channel
    via_template = reason is None and needs_template(channel_type, last_customer_at, now)
    return reason, customer, conversation, channel, via_template
