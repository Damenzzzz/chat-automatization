import hashlib
import re
import secrets
import uuid
from html import escape
from typing import Annotated, Any
from urllib.parse import urlsplit

import structlog
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, TenantDb, require_role
from app.channels.registry import get_adapters
from app.channels.store import load_channel
from app.channels.telegram import TOKEN, TelegramAdapter
from app.channels.types import ChannelAdapter, ChannelError
from app.core.config import get_settings
from app.core.crypto import CryptoError, decrypt_json, encrypt_json
from app.models import Channel

router = APIRouter(prefix="/channels", tags=["channels"])
log = structlog.get_logger()

Owner = Annotated[Principal, Depends(require_role("owner"))]
AdaptersDep = Annotated[dict[str, ChannelAdapter], Depends(get_adapters)]
DOMAIN = re.compile(r"^(localhost|([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,})$")


class ChannelOut(BaseModel):
    id: uuid.UUID
    type: str
    name: str | None
    status: str
    paused: bool
    last_error: str | None
    webhook_url: str | None = None
    verify_token: str | None = None
    public_key: str | None = None
    domain: str | None = None
    snippet: str | None = None
    widget: dict[str, Any] = Field(default_factory=dict)


class WidgetSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, max_length=80)
    greeting: str | None = Field(default=None, max_length=500)
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    side: str | None = Field(default=None, pattern=r"^(left|right)$")
    starters: list[str] | None = Field(default=None, max_length=4)
    invite: str | None = Field(default=None, max_length=80)
    invite_delay: int | None = Field(default=None, ge=5, le=120)
    language: str | None = Field(default=None, pattern=r"^(auto|ru|kk)$")

    @field_validator("starters")
    @classmethod
    def valid_starters(cls, value: list[str] | None) -> list[str] | None:
        if value is not None and any(not item.strip() or len(item) > 80 for item in value):
            raise ValueError("вопросы должны содержать до 80 символов")
        return [item.strip() for item in value] if value else value


class ChannelUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=200)
    paused: bool | None = None
    widget: WidgetSettings | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("название не может быть пустым")
        return cleaned


class WebIn(BaseModel):
    domain: str = Field(min_length=1, max_length=253)


class TelegramIn(BaseModel):
    token: SecretStr


class WhatsAppIn(BaseModel):
    phone_number_id: str = Field(pattern=r"^\d{5,32}$")
    waba_id: str = Field(pattern=r"^\d{5,32}$")
    access_token: SecretStr = Field(min_length=20, max_length=1024)
    app_secret: SecretStr = Field(min_length=16, max_length=256)


class CheckOut(BaseModel):
    ok: bool
    display_name: str | None = None
    error: str | None = None


def webhook_url(channel: Channel) -> str | None:
    if channel.type not in ("telegram", "whatsapp"):
        return None
    base = get_settings().public_api_url.rstrip("/")
    return f"{base}/webhooks/{channel.type}/{channel.id}"


def widget_snippet(channel: Channel) -> str | None:
    if channel.type != "web" or not channel.public_key:
        return None
    settings = get_settings()
    src = escape(f"{settings.public_web_url.rstrip('/')}/widget.js")
    api = escape(settings.public_api_url.rstrip("/"))
    return f'<script src="{src}" data-key="{channel.public_key}" data-api="{api}" async></script>'


def normalize_domain(raw: str) -> str | None:
    value = raw.strip().lower()
    host = urlsplit(value if "//" in value else f"//{value}").hostname
    if not host:
        return None
    try:
        host = host.encode("idna").decode()
    except UnicodeError:
        return None
    return host if DOMAIN.match(host) else None


def channel_out(channel: Channel) -> ChannelOut:
    return ChannelOut(
        id=channel.id,
        type=channel.type,
        name=channel.name,
        status=channel.status,
        paused=channel.paused,
        last_error=channel.last_error,
        webhook_url=webhook_url(channel),
        verify_token=channel.webhook_secret if channel.type == "whatsapp" else None,
        public_key=channel.public_key,
        domain=channel.domain,
        snippet=widget_snippet(channel),
        widget=channel.widget or {},
    )


async def upsert_channel(
    db: AsyncSession, principal: Principal, type_: str, external_id: str, **values: Any
) -> Channel:
    channel = await db.scalar(
        select(Channel).where(
            Channel.type == type_, Channel.external_id == external_id, Channel.status != "disabled"
        )
    )
    if channel is None:
        channel = Channel(tenant_id=principal.tenant_id, type=type_, external_id=external_id)
        db.add(channel)
    for key, value in values.items():
        setattr(channel, key, value)
    try:
        await db.flush()
    except IntegrityError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, "channel_in_use") from exc
    return channel


@router.get("")
async def list_channels(principal: Owner, db: TenantDb) -> list[ChannelOut]:
    rows = await db.scalars(
        select(Channel).where(Channel.status != "disabled").order_by(Channel.created_at)
    )
    return [channel_out(c) for c in rows]


@router.post("/telegram", status_code=status.HTTP_201_CREATED)
async def connect_telegram(
    body: TelegramIn, principal: Owner, db: TenantDb, adapters: AdaptersDep
) -> ChannelOut:
    token = body.token.get_secret_value().strip()
    if not TOKEN.match(token):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "telegram_token_invalid")
    if not get_settings().public_api_url.startswith("https://"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "public_url_not_https")
    adapter = adapters["telegram"]
    assert isinstance(adapter, TelegramAdapter)  # noqa: S101
    secret = secrets.token_urlsafe(32)
    try:
        me = await adapter.get_me(token)
        channel = await upsert_channel(
            db,
            principal,
            "telegram",
            str(me["id"]),
            name=f"@{me.get('username')}",
            credentials_enc=encrypt_json({"token": token}),
            webhook_secret=secret,
            status="active",
            last_error=None,
        )
        await adapter.set_webhook(token, webhook_url(channel) or "", secret)
    except ChannelError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "telegram_token_invalid") from exc
    return channel_out(channel)


@router.post("/whatsapp", status_code=status.HTTP_201_CREATED)
async def connect_whatsapp(body: WhatsAppIn, principal: Owner, db: TenantDb) -> ChannelOut:
    # сам phone_number_id хранится только зашифрованным, для уникальности — его хеш
    external_id = hashlib.sha256(body.phone_number_id.encode()).hexdigest()
    existing = await db.scalar(
        select(Channel.webhook_secret).where(
            Channel.type == "whatsapp", Channel.external_id == external_id
        )
    )
    credentials = {
        "phone_number_id": body.phone_number_id,
        "waba_id": body.waba_id,
        "access_token": body.access_token.get_secret_value().strip(),
        "app_secret": body.app_secret.get_secret_value().strip(),
    }
    channel = await upsert_channel(
        db,
        principal,
        "whatsapp",
        external_id,
        credentials_enc=encrypt_json(credentials),
        webhook_secret=existing or secrets.token_urlsafe(32),
        status="pending",
        last_error=None,
    )
    return channel_out(channel)


@router.post("/web", status_code=status.HTTP_201_CREATED)
async def connect_web(body: WebIn, principal: Owner, db: TenantDb) -> ChannelOut:
    domain = normalize_domain(body.domain)
    if domain is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "domain_invalid")
    channel = await db.scalar(
        select(Channel).where(
            Channel.type == "web", Channel.domain == domain, Channel.status != "disabled"
        )
    )
    if channel is None:
        channel = Channel(
            tenant_id=principal.tenant_id,
            type="web",
            name=domain,
            domain=domain,
            public_key=secrets.token_urlsafe(24),
            status="active",
        )
        db.add(channel)
        await db.flush()
    return channel_out(channel)


@router.patch("/{channel_id}")
async def update_channel(
    channel_id: uuid.UUID, body: ChannelUpdateIn, principal: Owner, db: TenantDb
) -> ChannelOut:
    row = await db.get(Channel, channel_id)
    if row is None or row.status == "disabled":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "channel_not_found")
    if body.name is not None:
        row.name = body.name
    if body.paused is not None:
        row.paused = body.paused
    if body.widget is not None:
        if row.type != "web":
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "widget_web_only")
        row.widget = {**(row.widget or {}), **body.widget.model_dump(exclude_unset=True)}
    await db.flush()
    return channel_out(row)


@router.delete("/{channel_id}", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect_channel(
    channel_id: uuid.UUID, principal: Owner, db: TenantDb, adapters: AdaptersDep
) -> None:
    row = await db.get(Channel, channel_id)
    if row is None or row.status == "disabled":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "channel_not_found")
    if row.type == "telegram" and row.credentials_enc:
        adapter = adapters.get("telegram")
        if isinstance(adapter, TelegramAdapter):
            try:
                token = decrypt_json(row.credentials_enc).get("token")
                if isinstance(token, str) and token:
                    await adapter.delete_webhook(token)
            except (ChannelError, CryptoError) as exc:
                log.warning(
                    "channel.delete_webhook_failed",
                    channel_id=str(channel_id),
                    error=str(exc),
                )
    row.status = "disabled"
    row.paused = False
    row.last_error = None
    row.credentials_enc = None
    row.webhook_secret = None
    row.public_key = None
    row.external_id = None
    row.domain = None
    await db.flush()


@router.post("/{channel_id}/check")
async def check_channel(
    channel_id: uuid.UUID, principal: Owner, db: TenantDb, adapters: AdaptersDep
) -> CheckOut:
    row = await db.get(Channel, channel_id)
    if row is None or row.status == "disabled":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "channel_not_found")
    config = await load_channel(channel_id)
    adapter = adapters.get(row.type)
    if config is None or adapter is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "channel_not_found")
    result = await adapter.check(config)
    if result.ok:
        row.status, row.last_error = "active", None
        row.name = row.name or result.display_name
    else:
        row.status, row.last_error = "error", result.error
    return CheckOut(ok=result.ok, display_name=result.display_name, error=result.error)
