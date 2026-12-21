import secrets
import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, TenantDb, require_role
from app.core.crypto import encrypt_json
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.integrations.delivery import LeadEvent, WebhookEvent, deliver_attempt, webhook_config
from app.integrations.transport import UnsafeWebhookUrlError, resolve_target
from app.models import LeadWebhook, Tenant, WebhookDelivery

router = APIRouter(prefix="/integrations/webhook", tags=["integrations"])
Owner = Annotated[Principal, Depends(require_role("owner"))]


class WebhookIn(BaseModel):
    url: str = Field(min_length=1, max_length=2048)
    events: list[LeadEvent] = Field(min_length=1, max_length=2)
    is_active: bool


class WebhookOut(WebhookIn):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    consecutive_failures: int
    last_delivery_at: datetime | None
    last_success: bool | None


class WebhookSettings(BaseModel):
    webhook: WebhookOut | None


class WebhookSaved(BaseModel):
    webhook: WebhookOut
    secret: str | None = None


class WebhookSecret(BaseModel):
    secret: str


class WebhookTest(BaseModel):
    status_code: int | None
    success: bool
    failure: str | None


class DeliveryOut(WebhookTest):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    delivery_id: uuid.UUID
    event: WebhookEvent
    lead_id: uuid.UUID | None
    attempt: int
    created_at: datetime


async def require_webhook(db: AsyncSession) -> LeadWebhook:
    config = await webhook_config(db, lock=True)
    if config is None:
        raise HTTPException(404, "lead_webhook_not_found")
    return config


@router.get("")
async def get_webhook(principal: Owner, db: TenantDb, response: Response) -> WebhookSettings:
    response.headers["Cache-Control"] = "no-store"
    config = await webhook_config(db)
    return WebhookSettings(webhook=WebhookOut.model_validate(config) if config else None)


@router.put("", response_model_exclude_unset=True)
async def put_webhook(
    body: WebhookIn, principal: Owner, db: TenantDb, response: Response
) -> WebhookSaved:
    response.headers["Cache-Control"] = "no-store"
    try:
        url, _ = await resolve_target(body.url)
    except UnsafeWebhookUrlError as exc:
        raise HTTPException(422, str(exc)) from None

    await db.scalar(
        select(Tenant.id).where(Tenant.id == principal.tenant_id).with_for_update(key_share=True)
    )
    config = await webhook_config(db, lock=True)
    secret = None
    events: list[str] = list(dict.fromkeys(body.events))
    if config is None:
        secret = secrets.token_urlsafe(32)
        config = LeadWebhook(
            tenant_id=principal.tenant_id,
            url=str(url),
            secret_enc=encrypt_json({"secret": secret}),
            events=events,
            is_active=body.is_active,
        )
        db.add(config)
    else:
        if config.url != str(url):
            config.last_delivery_at = None
            config.last_success = None
        if config.url != str(url) or (body.is_active and not config.is_active):
            config.consecutive_failures = 0
        config.url = str(url)
        config.events = events
        config.is_active = body.is_active
    await db.flush()
    out = WebhookOut.model_validate(config)
    return WebhookSaved(webhook=out, secret=secret) if secret else WebhookSaved(webhook=out)


@router.post("/secret")
async def rotate_webhook_secret(
    principal: Owner, db: TenantDb, response: Response
) -> WebhookSecret:
    response.headers["Cache-Control"] = "no-store"
    config = await require_webhook(db)
    secret = secrets.token_urlsafe(32)
    config.secret_enc = encrypt_json({"secret": secret})
    return WebhookSecret(secret=secret)


@router.post("/test")
async def test_webhook(
    principal: Owner, db: TenantDb, redis: Annotated[Redis, Depends(get_redis)]
) -> WebhookTest:
    await limit(redis, f"webhook-test:{principal.tenant_id}", 6, 60)
    config = await require_webhook(db)
    result = await deliver_attempt(db, config, "ping", None, uuid.uuid4(), 1)
    if result is None:
        raise HTTPException(403, "demo_read_only")
    return WebhookTest(
        status_code=result.status_code, success=result.success, failure=result.failure
    )


@router.delete("", status_code=204)
async def delete_webhook(principal: Owner, db: TenantDb) -> None:
    config = await webhook_config(db, lock=True)
    if config is not None:
        await db.delete(config)


@router.get("/deliveries")
async def get_deliveries(
    principal: Owner, db: TenantDb, limit: Annotated[int, Query(ge=1, le=100)] = 20
) -> list[DeliveryOut]:
    rows = await db.scalars(
        select(WebhookDelivery)
        .order_by(WebhookDelivery.created_at.desc(), WebhookDelivery.id.desc())
        .limit(limit)
    )
    return [DeliveryOut.model_validate(row) for row in rows]
