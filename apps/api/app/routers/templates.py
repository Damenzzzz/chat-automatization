import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, TenantDb, require_role
from app.channels.registry import get_adapters
from app.channels.store import load_channel
from app.channels.types import ChannelAdapter, ChannelConfig, ChannelError
from app.channels.whatsapp import GraphApiError, WhatsAppAdapter
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.marketing.templates import (
    EDITABLE,
    apply_meta_status,
    create_payload,
    edit_payload,
    meta_error_reason,
    new_meta_name,
    template_problems,
)
from app.models import Channel, MessageTemplate

router = APIRouter(prefix="/templates", tags=["templates"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
Adapters = Annotated[Mapping[str, ChannelAdapter], Depends(get_adapters)]

SUBMITS_PER_HOUR = 20
REFRESHES_PER_HOUR = 120

TemplateLang = Literal["ru", "kk"]
TemplateCategory = Literal["MARKETING", "UTILITY"]


def _clean(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("must not be empty")
    return cleaned


class TemplateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    channel_id: uuid.UUID
    title: str = Field(min_length=1, max_length=200)
    lang: TemplateLang = "ru"
    category: TemplateCategory = "MARKETING"
    body: str = Field(min_length=1, max_length=1024)

    @field_validator("title", "body")
    @classmethod
    def clean_text(cls, value: str) -> str:
        return _clean(value)


class TemplatePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    lang: TemplateLang | None = None
    category: TemplateCategory | None = None
    body: str | None = Field(default=None, min_length=1, max_length=1024)

    @field_validator("title", "body")
    @classmethod
    def clean_optional(cls, value: str | None) -> str | None:
        return None if value is None else _clean(value)


class TemplateOut(BaseModel):
    id: uuid.UUID
    channel_id: uuid.UUID
    channel_name: str | None
    title: str
    name: str
    lang: str
    category: str
    body: str
    status: str
    rejection_reason: str | None
    submitted: bool
    submitted_at: datetime | None
    updated_at: datetime


def _out(template: MessageTemplate, channel_name: str | None) -> TemplateOut:
    return TemplateOut(
        id=template.id,
        channel_id=template.channel_id,
        channel_name=channel_name,
        title=template.title,
        name=template.name,
        lang=template.lang,
        category=template.category,
        body=template.body,
        status=template.status,
        rejection_reason=template.rejection_reason,
        submitted=template.meta_id is not None,
        submitted_at=template.submitted_at,
        updated_at=template.updated_at,
    )


async def _channel_name(db: AsyncSession, channel_id: uuid.UUID) -> str | None:
    return await db.scalar(select(Channel.name).where(Channel.id == channel_id))


async def _template(db: AsyncSession, template_id: uuid.UUID) -> MessageTemplate:
    template = await db.scalar(
        select(MessageTemplate).where(MessageTemplate.id == template_id).with_for_update()
    )
    if template is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "template_not_found")
    return template


def _check_body(body: str) -> None:
    problems = template_problems(body)
    if problems:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problems[0])


async def _meta(
    db: AsyncSession, template: MessageTemplate, adapters: Mapping[str, ChannelAdapter]
) -> tuple[WhatsAppAdapter, ChannelConfig]:
    row = await db.get(Channel, template.channel_id)
    if row is None or row.status == "disabled":
        raise HTTPException(status.HTTP_409_CONFLICT, "template_channel_unavailable")
    config = await load_channel(template.channel_id)
    adapter = adapters.get("whatsapp")
    if config is None or not isinstance(adapter, WhatsAppAdapter):
        raise HTTPException(status.HTTP_409_CONFLICT, "template_channel_unavailable")
    if not config.credentials.get("waba_id"):
        raise HTTPException(status.HTTP_409_CONFLICT, "template_waba_missing")
    return adapter, config


@router.get("")
async def list_templates(principal: Member, db: TenantDb) -> list[TemplateOut]:
    rows = (
        await db.execute(
            select(MessageTemplate, Channel.name)
            .join(Channel, Channel.id == MessageTemplate.channel_id)
            .where(Channel.status != "disabled")
            .order_by(MessageTemplate.created_at.desc(), MessageTemplate.id.desc())
        )
    ).all()
    return [_out(template, name) for template, name in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_template(body: TemplateIn, principal: Owner, db: TenantDb) -> TemplateOut:
    channel = await db.get(Channel, body.channel_id)
    if channel is None or channel.status == "disabled":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "channel_not_found")
    if channel.type != "whatsapp":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "template_channel_not_whatsapp")
    _check_body(body.body)
    template = MessageTemplate(
        tenant_id=principal.tenant_id,
        channel_id=channel.id,
        title=body.title,
        name=new_meta_name(),
        lang=body.lang,
        category=body.category,
        body=body.body,
        status="draft",
    )
    db.add(template)
    await db.flush()
    await db.refresh(template)
    return _out(template, channel.name)


@router.patch("/{template_id}")
async def update_template(
    template_id: uuid.UUID, body: TemplatePatch, principal: Owner, db: TenantDb
) -> TemplateOut:
    template = await _template(db, template_id)
    if template.status not in EDITABLE:
        raise HTTPException(status.HTTP_409_CONFLICT, "template_not_editable")
    if body.title is not None:
        template.title = body.title
    if body.body is not None:
        _check_body(body.body)
        template.body = body.body
    if body.category is not None:
        template.category = body.category
    if body.lang is not None and body.lang != template.lang:
        if template.meta_id is not None:
            raise HTTPException(status.HTTP_409_CONFLICT, "template_lang_locked")
        template.lang = body.lang
    template.updated_at = datetime.now(UTC)
    await db.flush()
    return _out(template, await _channel_name(db, template.channel_id))


@router.delete("/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_template(template_id: uuid.UUID, principal: Owner, db: TenantDb) -> None:
    template = await _template(db, template_id)
    if template.status not in EDITABLE:
        raise HTTPException(status.HTTP_409_CONFLICT, "template_not_deletable")
    await db.delete(template)


@router.post("/{template_id}/submit")
async def submit_template(
    template_id: uuid.UUID,
    principal: Owner,
    db: TenantDb,
    adapters: Adapters,
    redis: Annotated[Redis, Depends(get_redis)],
) -> TemplateOut:
    template = await _template(db, template_id)
    if template.status not in EDITABLE:
        raise HTTPException(status.HTTP_409_CONFLICT, "template_not_editable")
    _check_body(template.body)
    adapter, config = await _meta(db, template, adapters)
    await limit(redis, f"rl:template-submit:{principal.tenant_id}", SUBMITS_PER_HOUR, 3600)
    now = datetime.now(UTC)
    try:
        if template.meta_id is None:
            result = await adapter.create_template(config, create_payload(template))
            template.meta_id = str(result["id"])
            if not apply_meta_status(template, result.get("status") or "PENDING", None, now):
                template.status = "pending"
        else:
            await adapter.edit_template(config, template.meta_id, edit_payload(template))
            template.status = "pending"
            template.rejection_reason = None
        template.submitted_at = now
    except GraphApiError as exc:
        template.rejection_reason = meta_error_reason(str(exc).removeprefix("whatsapp: "))
    except (ChannelError, KeyError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "template_meta_unavailable") from exc
    template.updated_at = now
    await db.flush()
    return _out(template, await _channel_name(db, template.channel_id))


@router.post("/{template_id}/refresh")
async def refresh_template(
    template_id: uuid.UUID,
    principal: Owner,
    db: TenantDb,
    adapters: Adapters,
    redis: Annotated[Redis, Depends(get_redis)],
) -> TemplateOut:
    template = await _template(db, template_id)
    if template.meta_id is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "template_not_submitted")
    adapter, config = await _meta(db, template, adapters)
    await limit(redis, f"rl:template-refresh:{principal.tenant_id}", REFRESHES_PER_HOUR, 3600)
    try:
        info = await adapter.get_template(config, template.meta_id)
    except ChannelError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "template_meta_unavailable") from exc
    apply_meta_status(template, info.get("status"), info.get("rejected_reason"))
    await db.flush()
    return _out(template, await _channel_name(db, template.channel_id))
