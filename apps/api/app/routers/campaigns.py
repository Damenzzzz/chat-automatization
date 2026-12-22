import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from redis.asyncio import Redis
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, TenantDb, require_role
from app.billing.alerts import send_owner_message
from app.channels.registry import get_adapters
from app.channels.types import ChannelAdapter
from app.core.net import client_ip
from app.core.queue import Queue, get_queue
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.llm import LLM, LLMError, get_llm
from app.marketing.audience import (
    AudienceFilter,
    AudiencePreview,
    select_candidates,
    summarize_candidates,
)
from app.marketing.copy import CampaignTextRejectedError, suggest_campaign_text
from app.marketing.sender import SEND_CAMPAIGN, is_quiet_hours, next_allowed_time
from app.marketing.stats import CampaignStats, campaign_stats, list_campaign_counts
from app.marketing.templates import approved_template
from app.marketing.text import render_campaign_message
from app.models import Campaign, CampaignRecipient, MessageTemplate, Tenant, User

router = APIRouter(prefix="/campaigns", tags=["campaigns"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
CampaignQueue = Annotated[Queue, Depends(get_queue)]
CampaignAdapters = Annotated[Mapping[str, ChannelAdapter], Depends(get_adapters)]

PREVIEWS_PER_HOUR = 120
SUGGESTS_PER_HOUR = 30
TEST_SENDS_PER_HOUR = 20

CampaignLang = Literal["ru", "kk"]


def _strip_required(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("must not be empty")
    return cleaned


class CampaignIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=2000)
    lang: CampaignLang = "ru"
    audience_filter: AudienceFilter = Field(default_factory=AudienceFilter)
    template_id: uuid.UUID | None = None

    @field_validator("name", "body")
    @classmethod
    def clean_text(cls, value: str) -> str:
        return _strip_required(value)


class CampaignPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, min_length=1, max_length=2000)
    lang: CampaignLang | None = None
    audience_filter: AudienceFilter | None = None
    template_id: uuid.UUID | None = None

    @field_validator("name", "body")
    @classmethod
    def clean_optional(cls, value: str | None) -> str | None:
        return None if value is None else _strip_required(value)


class CampaignRow(BaseModel):
    id: uuid.UUID
    name: str
    lang: str
    status: str
    scheduled_at: datetime | None
    sent_at: datetime | None
    created_at: datetime
    total: int
    pending: int
    sent: int
    failed: int
    skipped: int


class CampaignList(BaseModel):
    total: int
    items: list[CampaignRow]


class CampaignTemplate(BaseModel):
    id: uuid.UUID
    title: str
    status: str
    lang: str


class CampaignDetail(BaseModel):
    id: uuid.UUID
    name: str
    body: str
    lang: str
    audience_filter: AudienceFilter
    template_id: uuid.UUID | None
    template: CampaignTemplate | None
    status: str
    scheduled_at: datetime | None
    sent_at: datetime | None
    created_at: datetime
    updated_at: datetime
    stats: CampaignStats
    quiet_hours_now: bool
    next_allowed_at: datetime | None


class CampaignPreviewOut(AudiencePreview):
    quiet_hours_now: bool
    next_allowed_at: datetime | None


class SuggestTextIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    occasion: str = Field(min_length=2, max_length=300)
    product_ids: list[uuid.UUID] = Field(default_factory=list, max_length=10)
    lang: CampaignLang = "ru"

    @field_validator("occasion")
    @classmethod
    def clean_occasion(cls, value: str) -> str:
        return _strip_required(value)


class SuggestTextOut(BaseModel):
    text: str


class TestSendIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: str = Field(min_length=1, max_length=2000)
    lang: CampaignLang = "ru"
    sample_name: str | None = Field(default=None, max_length=200)

    @field_validator("body")
    @classmethod
    def clean_body(cls, value: str) -> str:
        return _strip_required(value)


class TestSendOut(BaseModel):
    sent: int


class CampaignSendIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm: bool = False
    expected_recipients: int = Field(ge=0)


def _own_user(principal: Principal) -> uuid.UUID | None:
    return None if principal.actor_id else principal.user_id


async def _quiet_info(
    db: AsyncSession, tenant_id: uuid.UUID, now: datetime
) -> tuple[bool, datetime | None]:
    tz_name = await db.scalar(select(Tenant.timezone).where(Tenant.id == tenant_id))
    quiet = is_quiet_hours(now, tz_name)
    return quiet, next_allowed_time(now, tz_name) if quiet else None


async def _campaign_detail(
    db: AsyncSession, tenant_id: uuid.UUID, campaign: Campaign
) -> CampaignDetail:
    now = datetime.now(UTC)
    quiet, next_at = await _quiet_info(db, tenant_id, now)
    stats = await campaign_stats(db, campaign.id)
    template = await db.get(MessageTemplate, campaign.template_id) if campaign.template_id else None
    return CampaignDetail(
        id=campaign.id,
        name=campaign.name,
        body=campaign.body,
        lang=campaign.lang,
        audience_filter=AudienceFilter.model_validate(campaign.audience_filter or {}),
        template_id=campaign.template_id,
        template=(
            CampaignTemplate(
                id=template.id, title=template.title, status=template.status, lang=template.lang
            )
            if template
            else None
        ),
        status=campaign.status,
        scheduled_at=campaign.scheduled_at,
        sent_at=campaign.sent_at,
        created_at=campaign.created_at,
        updated_at=campaign.updated_at,
        stats=stats,
        quiet_hours_now=quiet,
        next_allowed_at=next_at,
    )


@router.get("")
async def list_campaigns(
    principal: Member,
    db: TenantDb,
    limit_: Annotated[int, Query(alias="limit", ge=1, le=100)] = 30,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> CampaignList:
    total = int(await db.scalar(select(func.count()).select_from(Campaign)) or 0)
    rows = list(
        await db.scalars(
            select(Campaign)
            .order_by(Campaign.created_at.desc(), Campaign.id.desc())
            .limit(limit_)
            .offset(offset)
        )
    )
    counts = await list_campaign_counts(db, [item.id for item in rows])
    items = [
        CampaignRow(
            id=item.id,
            name=item.name,
            lang=item.lang,
            status=item.status,
            scheduled_at=item.scheduled_at,
            sent_at=item.sent_at,
            created_at=item.created_at,
            total=counts[item.id]["total"],
            pending=counts[item.id]["pending"] + counts[item.id]["sending"],
            sent=counts[item.id]["sent"],
            failed=counts[item.id]["failed"],
            skipped=counts[item.id]["skipped"],
        )
        for item in rows
    ]
    return CampaignList(total=total, items=items)


@router.post("/preview")
async def preview_audience(
    body: AudienceFilter,
    request: Request,
    principal: Member,
    db: TenantDb,
    redis: Annotated[Redis, Depends(get_redis)],
    template_id: Annotated[uuid.UUID | None, Query()] = None,
) -> CampaignPreviewOut:
    key = f"rl:campaign-preview:{principal.tenant_id}:{client_ip(request)}"
    await limit(redis, key, PREVIEWS_PER_HOUR, 3600)
    now = datetime.now(UTC)
    template = await approved_template(db, template_id)
    candidates = await select_candidates(db, body, now, template.channel_id if template else None)
    summary = summarize_candidates(candidates)
    quiet, next_at = await _quiet_info(db, principal.tenant_id, now)
    return CampaignPreviewOut(
        **summary.model_dump(),
        quiet_hours_now=quiet,
        next_allowed_at=next_at,
    )


@router.post("/suggest-text")
async def suggest_text(
    body: SuggestTextIn,
    principal: Owner,
    db: TenantDb,
    redis: Annotated[Redis, Depends(get_redis)],
    llm: Annotated[LLM | None, Depends(get_llm)],
) -> SuggestTextOut:
    if llm is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "llm_unavailable")
    await limit(redis, f"rl:campaign-suggest:{principal.tenant_id}", SUGGESTS_PER_HOUR, 3600)
    try:
        text = await suggest_campaign_text(
            db,
            principal.tenant_id,
            llm,
            occasion=body.occasion,
            product_ids=body.product_ids,
            lang=body.lang,
        )
    except CampaignTextRejectedError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "campaign_text_invalid") from exc
    except LLMError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "llm_failed") from exc
    return SuggestTextOut(text=text)


@router.post("/test-send")
async def test_send_campaign(
    body: TestSendIn,
    principal: Owner,
    db: TenantDb,
    redis: Annotated[Redis, Depends(get_redis)],
    adapters: CampaignAdapters,
) -> TestSendOut:
    await limit(redis, f"rl:campaign-test:{principal.tenant_id}", TEST_SENDS_PER_HOUR, 3600)
    sample = body.sample_name
    if sample is None:
        sample = await db.scalar(select(User.name).where(User.id == principal.user_id))
    rendered = render_campaign_message(body.body, sample, campaign_lang=body.lang)
    sent = await send_owner_message(principal.tenant_id, rendered, adapters)
    if sent == 0:
        raise HTTPException(status.HTTP_409_CONFLICT, "owner_telegram_not_linked")
    return TestSendOut(sent=sent)


async def _check_template(db: AsyncSession, template_id: uuid.UUID | None) -> None:
    if template_id is None:
        return
    template = await db.get(MessageTemplate, template_id)
    if template is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "template_not_found")
    if template.category != "MARKETING":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "template_not_marketing")


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_campaign(body: CampaignIn, principal: Owner, db: TenantDb) -> CampaignDetail:
    await _check_template(db, body.template_id)
    campaign = Campaign(
        tenant_id=principal.tenant_id,
        name=body.name,
        body=body.body,
        lang=body.lang,
        audience_filter=body.audience_filter.model_dump(mode="json"),
        template_id=body.template_id,
        status="draft",
        created_by=_own_user(principal),
    )
    db.add(campaign)
    await db.flush()
    await db.refresh(campaign)
    return await _campaign_detail(db, principal.tenant_id, campaign)


@router.get("/{campaign_id}")
async def get_campaign(campaign_id: uuid.UUID, principal: Member, db: TenantDb) -> CampaignDetail:
    campaign = await db.get(Campaign, campaign_id)
    if campaign is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "campaign_not_found")
    return await _campaign_detail(db, principal.tenant_id, campaign)


@router.patch("/{campaign_id}")
async def update_campaign(
    campaign_id: uuid.UUID, body: CampaignPatch, principal: Owner, db: TenantDb
) -> CampaignDetail:
    campaign = await db.scalar(select(Campaign).where(Campaign.id == campaign_id).with_for_update())
    if campaign is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "campaign_not_found")
    if campaign.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "campaign_not_editable")
    fields = body.model_fields_set
    if "name" in fields and body.name is not None:
        campaign.name = body.name
    if "body" in fields and body.body is not None:
        campaign.body = body.body
    if "lang" in fields and body.lang is not None:
        campaign.lang = body.lang
    if "audience_filter" in fields and body.audience_filter is not None:
        campaign.audience_filter = body.audience_filter.model_dump(mode="json")
    if "template_id" in fields:
        await _check_template(db, body.template_id)
        campaign.template_id = body.template_id
    campaign.updated_at = datetime.now(UTC)
    await db.flush()
    return await _campaign_detail(db, principal.tenant_id, campaign)


@router.post("/{campaign_id}/send")
async def launch_campaign(
    campaign_id: uuid.UUID,
    body: CampaignSendIn,
    principal: Owner,
    db: TenantDb,
    queue: CampaignQueue,
    background: BackgroundTasks,
) -> CampaignDetail:
    if not body.confirm:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "campaign_confirm_required")

    campaign = await db.scalar(select(Campaign).where(Campaign.id == campaign_id).with_for_update())
    if campaign is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "campaign_not_found")
    if campaign.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "campaign_not_sendable")

    now = datetime.now(UTC)
    template = await approved_template(db, campaign.template_id)
    if campaign.template_id is not None and template is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "campaign_template_not_approved")
    flt = AudienceFilter.model_validate(campaign.audience_filter or {})
    candidates = await select_candidates(db, flt, now, template.channel_id if template else None)
    eligible = sum(1 for c in candidates if c.skip_reason is None)
    if eligible == 0:
        raise HTTPException(status.HTTP_409_CONFLICT, "campaign_no_recipients")
    if body.expected_recipients != eligible:
        raise HTTPException(status.HTTP_409_CONFLICT, "campaign_audience_changed")

    rows = [
        {
            "tenant_id": principal.tenant_id,
            "campaign_id": campaign.id,
            "customer_id": c.customer_id,
            "conversation_id": c.conversation_id,
            "channel_id": c.channel_id,
            "channel": c.channel,
            "status": "pending" if c.skip_reason is None else "skipped",
            "reason": c.skip_reason,
            "sent_at": None if c.skip_reason is None else now,
        }
        for c in candidates
    ]
    if rows:
        await db.execute(
            insert(CampaignRecipient).on_conflict_do_nothing(
                index_elements=[CampaignRecipient.campaign_id, CampaignRecipient.customer_id]
            ),
            rows,
        )

    quiet, wake_at = await _quiet_info(db, principal.tenant_id, now)
    defer_by: float | None = None
    job_id = f"campaign:{campaign.id}:start"
    if quiet and wake_at is not None:
        campaign.status = "scheduled"
        campaign.scheduled_at = wake_at
        defer_by = max(1.0, (wake_at - now).total_seconds())
        job_id = f"campaign:{campaign.id}:{int(wake_at.timestamp())}"
    else:
        campaign.status = "sending"
        campaign.sent_at = now
    campaign.updated_at = now
    await db.flush()

    background.add_task(
        queue.enqueue,
        SEND_CAMPAIGN,
        str(principal.tenant_id),
        str(campaign.id),
        job_id=job_id,
        defer_by=defer_by,
    )
    return await _campaign_detail(db, principal.tenant_id, campaign)


@router.post("/{campaign_id}/cancel")
async def cancel_campaign(campaign_id: uuid.UUID, principal: Owner, db: TenantDb) -> CampaignDetail:
    campaign = await db.scalar(select(Campaign).where(Campaign.id == campaign_id).with_for_update())
    if campaign is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "campaign_not_found")
    if campaign.status not in ("scheduled", "sending"):
        raise HTTPException(status.HTTP_409_CONFLICT, "campaign_not_cancellable")

    now = datetime.now(UTC)
    campaign.status = "cancelled"
    campaign.updated_at = now
    await db.execute(
        update(CampaignRecipient)
        .where(
            CampaignRecipient.campaign_id == campaign.id,
            CampaignRecipient.status == "pending",
        )
        .values(status="skipped", reason="cancelled", updated_at=now)
    )
    await db.flush()
    return await _campaign_detail(db, principal.tenant_id, campaign)
