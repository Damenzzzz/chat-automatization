import json
import secrets
import uuid
from typing import Annotated, Any

import structlog
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from fastapi.responses import PlainTextResponse
from redis.asyncio import Redis

from app.billing.alerts import NOTIFY_OWNER, link_owner, owner_link_token
from app.channels.gateway import Gateway
from app.channels.http import read_body
from app.channels.registry import get_adapters
from app.channels.store import load_channel
from app.channels.types import ChannelAdapter, ChannelConfig, IncomingMessage
from app.channels.whatsapp import marketing_stops, template_status_updates, verify_signature
from app.core.queue import Queue, get_queue
from app.core.redis import get_redis
from app.marketing.templates import apply_marketing_stops, apply_template_updates

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
OWNER_LINKED = "Готово: уведомления о балансе Satushy будут приходить в этот чат."
log = structlog.get_logger()


def get_gateway(
    redis: Annotated[Redis, Depends(get_redis)], queue: Annotated[Queue, Depends(get_queue)]
) -> Gateway:
    return Gateway(redis, queue)


GatewayDep = Annotated[Gateway, Depends(get_gateway)]
AdaptersDep = Annotated[dict[str, ChannelAdapter], Depends(get_adapters)]


async def channel_of_type(channel_id: uuid.UUID, type_: str) -> ChannelConfig:
    channel = await load_channel(channel_id)
    if channel is None or channel.type != type_ or channel.status == "disabled":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "channel_not_found")
    return channel


def parse_payload(
    adapter: ChannelAdapter, channel: ChannelConfig, body: bytes
) -> list[IncomingMessage]:
    try:
        payload: dict[str, Any] = json.loads(body)
        return adapter.parse(channel, payload)
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        # платформа ретраит не-2xx бесконечно, а этот запрос не станет лучше
        log.warning("channel.bad_payload", channel_id=str(channel.id), error=type(exc).__name__)
        return []


async def accept_all(
    gateway: Gateway, channel: ChannelConfig, messages: list[IncomingMessage]
) -> None:
    if channel.status == "disabled":
        return
    for message in messages:
        await gateway.accept(channel, message)


async def handle_owner_link(gateway: Gateway, channel: ChannelConfig, body: bytes) -> bool:
    try:
        link = owner_link_token(json.loads(body))
    except (ValueError, KeyError, TypeError, AttributeError):
        return False
    if link is None:
        return False
    token, chat_id = link
    if await link_owner(gateway.redis, channel.tenant_id, token, chat_id):
        await gateway.queue.enqueue(NOTIFY_OWNER, str(channel.tenant_id), OWNER_LINKED)
    return True


async def apply_whatsapp_events(channel: ChannelConfig, body: bytes) -> None:
    try:
        payload = json.loads(body)
        updates = template_status_updates(payload)
        stops = marketing_stops(payload)
    except (ValueError, TypeError, AttributeError):
        return
    if updates:
        await apply_template_updates(channel, updates)
    if stops:
        await apply_marketing_stops(channel, stops)


@router.post("/telegram/{channel_id}")
async def telegram_webhook(
    channel_id: uuid.UUID,
    request: Request,
    gateway: GatewayDep,
    adapters: AdaptersDep,
    secret: Annotated[str | None, Header(alias="X-Telegram-Bot-Api-Secret-Token")] = None,
) -> dict[str, bool]:
    channel = await channel_of_type(channel_id, "telegram")
    expected = channel.webhook_secret
    if not expected or not secret or not secrets.compare_digest(secret.encode(), expected.encode()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid_secret")
    body = await read_body(request)
    if await handle_owner_link(gateway, channel, body):
        return {"ok": True}
    await accept_all(gateway, channel, parse_payload(adapters["telegram"], channel, body))
    return {"ok": True}


@router.get("/whatsapp/{channel_id}", response_class=PlainTextResponse)
async def whatsapp_verify(
    channel_id: uuid.UUID,
    mode: Annotated[str, Query(alias="hub.mode")] = "",
    token: Annotated[str, Query(alias="hub.verify_token")] = "",
    challenge: Annotated[str, Query(alias="hub.challenge", max_length=256)] = "",
) -> str:
    channel = await channel_of_type(channel_id, "whatsapp")
    expected = channel.webhook_secret
    if (
        mode != "subscribe"
        or not expected
        or not secrets.compare_digest(token.encode(), expected.encode())
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "verification_failed")
    return challenge


@router.post("/whatsapp/{channel_id}")
async def whatsapp_webhook(
    channel_id: uuid.UUID,
    request: Request,
    gateway: GatewayDep,
    adapters: AdaptersDep,
    signature: Annotated[str | None, Header(alias="X-Hub-Signature-256")] = None,
) -> dict[str, bool]:
    channel = await channel_of_type(channel_id, "whatsapp")
    body = await read_body(request)
    if not verify_signature(channel.credentials.get("app_secret", ""), body, signature):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid_signature")
    await apply_whatsapp_events(channel, body)
    await accept_all(gateway, channel, parse_payload(adapters["whatsapp"], channel, body))
    return {"ok": True}
