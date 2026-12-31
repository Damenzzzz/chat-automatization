import re
import time
import uuid
from collections.abc import AsyncIterator
from typing import Annotated, Any
from urllib.parse import urlsplit, urlunsplit

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from redis.asyncio import Redis
from sqlalchemy import select
from starlette.datastructures import UploadFile

from app.agent.understand import is_injection
from app.catalog.photos import load_photo, photo_response
from app.channels.gateway import Gateway
from app.channels.http import read_body
from app.channels.http import read_form as read_multipart
from app.channels.orders import (
    ContactFields,
    OrderIn,
    OrderRejectedError,
    RatingIn,
    leave_contact,
    place_order,
    rate_dialog,
)
from app.channels.registry import get_adapters
from app.channels.store import load_channel_by_key
from app.channels.types import ChannelAdapter, ChannelConfig, IncomingMessage
from app.channels.web import (
    customer_id,
    new_session,
    origin_allowed,
    session_valid,
    stream_key,
)
from app.channels.widget import widget_config as build_config
from app.core.config import get_settings
from app.core.images import PHOTO_MAX_BYTES, ImageRejectedError
from app.core.net import client_ip
from app.core.queue import Queue, get_queue
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.core.storage import Storage, get_storage
from app.db.session import tenant_session
from app.models import Product
from app.photos import PhotoError, photo_id_for, save_photo
from app.routers.webhooks import GatewayDep

router = APIRouter(prefix="/widget", tags=["widget"])

SESSION = re.compile(r"^[A-Za-z0-9_-]{22,48}\.[A-Za-z0-9_-]{22}$")
EVENT_ID = re.compile(r"^\d+-\d+$")
MAX_BODY = 16 * 1024
SESSION_PER_MINUTE = 20
IP_PER_MINUTE = 60
FORMS_PER_HOUR = 10
FORMS_PER_IP_HOUR = 30
PHOTOS_PER_HOUR = 20
PHOTOS_PER_IP_HOUR = 60
IMAGES_PER_IP_MINUTE = 300
SSE_BLOCK_MS = 15_000
SSE_MAX_SECONDS = 300

RedisDep = Annotated[Redis, Depends(get_redis)]
AdaptersDep = Annotated[dict[str, ChannelAdapter], Depends(get_adapters)]
QueueDep = Annotated[Queue, Depends(get_queue)]
StorageDep = Annotated[Storage, Depends(get_storage)]
OriginHeader = Annotated[str | None, Header(alias="Origin")]
SessionHeader = Annotated[str | None, Header(alias="X-Widget-Session")]


class WidgetMessageIn(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")
    text: str | None = Field(default=None, max_length=2000)
    payload: str | None = Field(default=None, max_length=64)
    page: "WidgetPage | None" = None


class WidgetPage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(max_length=500)
    title: str = Field(max_length=200)


class WidgetPhotoIn(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")
    text: str = Field(default="", max_length=2000)
    page: WidgetPage | None = None


def cors_headers(origin: str) -> dict[str, str]:
    return {"Access-Control-Allow-Origin": origin, "Vary": "Origin"}


async def widget_channel(public_key: str, origin: OriginHeader = None) -> ChannelConfig:
    channel = await load_channel_by_key(public_key)
    if channel is None or channel.type != "web" or channel.status != "active":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "widget_not_found")
    if not origin_allowed(channel.domain, origin):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "origin_not_allowed")
    return channel


ChannelDep = Annotated[ChannelConfig, Depends(widget_channel)]


def client_session(session: str | None, origin: str) -> str:
    if not session or not SESSION.match(session) or not session_valid(session):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "session_invalid", headers=cors_headers(origin)
        )
    return session


async def enforce_limit(redis: Any, key: str, count: int, origin: str, window: int = 60) -> None:
    await limit(redis, key, count, window, cors_headers(origin))


@router.options("/{public_key}/{path}", include_in_schema=False)
async def preflight(channel: ChannelDep, origin: OriginHeader = None) -> Response:
    return Response(
        status_code=status.HTTP_204_NO_CONTENT,
        headers={
            **cors_headers(origin or ""),
            "Access-Control-Allow-Methods": "GET, POST",
            "Access-Control-Allow-Headers": "Content-Type, X-Widget-Session, Last-Event-ID",
            "Access-Control-Max-Age": "600",
        },
    )


@router.post("/{public_key}/session")
async def open_session(
    request: Request, channel: ChannelDep, redis: RedisDep, origin: OriginHeader = None
) -> JSONResponse:
    origin = origin or ""
    per_hour = get_settings().widget_sessions_per_ip_hour
    key = f"widget-new:{channel.id}:{client_ip(request)}"
    await enforce_limit(redis, key, per_hour, origin, 3600)
    return JSONResponse({"session": new_session()}, headers=cors_headers(origin))


@router.get("/{public_key}/config")
async def get_config(
    request: Request, channel: ChannelDep, redis: RedisDep, origin: OriginHeader = None
) -> JSONResponse:
    origin = origin or ""
    await enforce_limit(
        redis, f"widget-config:{channel.id}:{client_ip(request)}", IP_PER_MINUTE, origin
    )
    async with tenant_session(channel.tenant_id) as db:
        config = await build_config(db, channel.tenant_id, channel.widget, paused=channel.paused)
    return JSONResponse(
        config.model_dump(),
        headers={**cors_headers(origin), "Cache-Control": "private, max-age=300"},
    )


@router.get("/{public_key}/products/{product_id}/photo", response_class=Response)
async def product_photo(
    public_key: str, product_id: uuid.UUID, request: Request, redis: RedisDep, storage: StorageDep
) -> Response:
    """Без проверки Origin: тег img его не шлёт, а фото товара и так видят все покупатели."""
    channel = await load_channel_by_key(public_key)
    if channel is None or channel.type != "web" or channel.status != "active":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "widget_not_found")
    await limit(
        redis, f"widget-image:{channel.id}:{client_ip(request)}", IMAGES_PER_IP_MINUTE, 60, {}
    )
    async with tenant_session(channel.tenant_id) as db:
        key = await db.scalar(
            select(Product.photo_key).where(Product.id == product_id, Product.is_active)
        )
    data = await load_photo(storage, key) if key else None
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "photo_not_found")
    return photo_response(data, "public")


async def buyer(
    request: Request, channel: ChannelConfig, redis: Any, session: str | None, origin: str
) -> str:
    """Подписанная сессия и общие лимиты для всего, что пишет покупатель."""
    customer = customer_id(client_session(session, origin))
    client = client_ip(request)
    await enforce_limit(redis, f"widget-ip:{channel.id}:{client}", IP_PER_MINUTE, origin)
    per_hour = get_settings().widget_channel_messages_per_hour
    await enforce_limit(redis, f"widget-channel:{channel.id}", per_hour, origin, 3600)
    await enforce_limit(redis, f"widget-session:{customer}", SESSION_PER_MINUTE, origin)
    return customer


@router.post("/{public_key}/messages")
async def post_message(
    request: Request,
    channel: ChannelDep,
    gateway: GatewayDep,
    adapters: AdaptersDep,
    redis: RedisDep,
    origin: OriginHeader = None,
    session: SessionHeader = None,
) -> JSONResponse:
    origin = origin or ""
    await buyer(request, channel, redis, session, origin)
    try:
        body = WidgetMessageIn.model_validate_json(await read_body(request, MAX_BODY))
    except ValidationError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "message_invalid", headers=cors_headers(origin)
        ) from exc
    messages = adapters["web"].parse(channel, {"session": session, **body.model_dump()})
    if not messages:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "message_empty", headers=cors_headers(origin)
        )
    return await take_message(gateway, channel, messages[0], body.page, origin)


async def take_message(
    gateway: Gateway,
    channel: ChannelConfig,
    message: IncomingMessage,
    page: WidgetPage | None,
    origin: str,
) -> JSONResponse:
    message.page = clean_page(page.model_dump(), channel.domain) if page else None
    accepted = await gateway.accept(channel, message)
    return JSONResponse(
        {"accepted": accepted},
        status_code=status.HTTP_202_ACCEPTED,
        headers=cors_headers(origin),
    )


async def read_photo_form(request: Request) -> tuple[WidgetPhotoIn, bytes]:
    form = await read_multipart(request, PHOTO_MAX_BYTES + MAX_BODY)
    try:
        file = form.get("file")
        if not isinstance(file, UploadFile):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "photo_missing")
        url = form.get("page_url")
        fields = WidgetPhotoIn.model_validate(
            {
                "id": form.get("id"),
                "text": form.get("text") or "",
                "page": {"url": url, "title": form.get("page_title") or ""} if url else None,
            }
        )
        return fields, await file.read(PHOTO_MAX_BYTES + 1)
    finally:
        await form.close()


@router.post("/{public_key}/photos")
async def post_photo(
    request: Request,
    channel: ChannelDep,
    gateway: GatewayDep,
    adapters: AdaptersDep,
    redis: RedisDep,
    storage: StorageDep,
    origin: OriginHeader = None,
    session: SessionHeader = None,
) -> JSONResponse:
    origin = origin or ""
    customer = await buyer(request, channel, redis, session, origin)
    client = client_ip(request)
    await enforce_limit(redis, f"widget-photo:{customer}", PHOTOS_PER_HOUR, origin, 3600)
    await enforce_limit(
        redis, f"widget-photo-ip:{channel.id}:{client}", PHOTOS_PER_IP_HOUR, origin, 3600
    )
    try:
        body, data = await read_photo_form(request)
        photo = await save_photo(
            storage, channel.tenant_id, photo_id_for(channel.id, customer, body.id), data
        )
    except ValidationError:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "message_invalid", headers=cors_headers(origin)
        ) from None
    except ImageRejectedError as exc:
        too_large = str(exc) == "image_too_large"
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE
            if too_large
            else status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            str(exc),
            headers=cors_headers(origin),
        ) from None
    except PhotoError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, str(exc), headers=cors_headers(origin)
        ) from None
    except HTTPException as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=cors_headers(origin)) from None
    [message] = adapters["web"].parse(
        channel,
        {"session": session, "id": body.id, "text": body.text, "photo_id": photo["photo_id"]},
    )
    return await take_message(gateway, channel, message, body.page, origin)


async def read_form[Form: BaseModel](model: type[Form], request: Request, origin: str) -> Form:
    try:
        return model.model_validate_json(await read_body(request, MAX_BODY))
    except ValidationError as exc:
        wrong_phone = any(error["loc"][:1] == ("phone",) for error in exc.errors())
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "phone_invalid" if wrong_phone else "form_invalid",
            headers=cors_headers(origin),
        ) from None


async def enforce_forms(
    redis: Any, channel: ChannelConfig, customer: str, request: Request, origin: str
) -> None:
    """Каждая форма будит владельца сообщением, поэтому лимит строже, чем у переписки."""
    client = client_ip(request)
    await enforce_limit(redis, f"widget-form:{customer}", FORMS_PER_HOUR, origin, 3600)
    await enforce_limit(
        redis, f"widget-form-ip:{channel.id}:{client}", FORMS_PER_IP_HOUR, origin, 3600
    )


def rejected(exc: OrderRejectedError, origin: str) -> JSONResponse:
    return JSONResponse(
        {"detail": exc.code, **exc.data},
        status_code=status.HTTP_409_CONFLICT,
        headers=cors_headers(origin),
    )


@router.post("/{public_key}/orders")
async def post_order(
    request: Request,
    channel: ChannelDep,
    redis: RedisDep,
    queue: QueueDep,
    origin: OriginHeader = None,
    session: SessionHeader = None,
) -> JSONResponse:
    origin = origin or ""
    customer = await buyer(request, channel, redis, session, origin)
    form = await read_form(OrderIn, request, origin)
    await enforce_forms(redis, channel, customer, request, origin)
    try:
        order = await place_order(channel, customer, form, queue)
    except OrderRejectedError as exc:
        return rejected(exc, origin)
    return JSONResponse(
        order.model_dump(), status_code=status.HTTP_201_CREATED, headers=cors_headers(origin)
    )


@router.post("/{public_key}/contact")
async def post_contact(
    request: Request,
    channel: ChannelDep,
    redis: RedisDep,
    queue: QueueDep,
    origin: OriginHeader = None,
    session: SessionHeader = None,
) -> JSONResponse:
    origin = origin or ""
    customer = await buyer(request, channel, redis, session, origin)
    form = await read_form(ContactFields, request, origin)
    await enforce_forms(redis, channel, customer, request, origin)
    try:
        await leave_contact(channel, customer, form, queue)
    except OrderRejectedError as exc:
        return rejected(exc, origin)
    return JSONResponse(
        {"accepted": True}, status_code=status.HTTP_201_CREATED, headers=cors_headers(origin)
    )


@router.post("/{public_key}/rating")
async def post_rating(
    request: Request,
    channel: ChannelDep,
    redis: RedisDep,
    origin: OriginHeader = None,
    session: SessionHeader = None,
) -> JSONResponse:
    origin = origin or ""
    customer = await buyer(request, channel, redis, session, origin)
    form = await read_form(RatingIn, request, origin)
    if not await rate_dialog(channel, customer, helpful=form.helpful):
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "nothing_to_rate", headers=cors_headers(origin)
        )
    return JSONResponse({"accepted": True}, headers=cors_headers(origin))


def clean_page(page: dict[str, str] | None, domain: str | None) -> dict[str, str] | None:
    if not page or not domain:
        return None
    try:
        parts = urlsplit(page.get("url", ""))
        host = (parts.hostname or "").lower()
    except ValueError:
        return None
    bare = domain.removeprefix("www.").lower()
    if parts.scheme not in ("http", "https") or host not in (bare, f"www.{bare}"):
        return None
    path = parts.path[:500]
    safe_url = urlunsplit((parts.scheme, host, path, "", ""))[:500]
    title = " ".join(page.get("title", "").split())[:200]
    return {"url": safe_url, "title": "" if is_injection(title) else title}


async def event_stream(redis: Any, key: str, last_id: str, request: Request) -> AsyncIterator[str]:
    deadline = time.monotonic() + SSE_MAX_SECONDS
    yield "retry: 3000\n\n"
    while time.monotonic() < deadline and not await request.is_disconnected():
        rows = await redis.xread({key: last_id}, count=20, block=SSE_BLOCK_MS)
        if not rows:
            yield ": ping\n\n"
            continue
        for _, entries in rows:
            for event_id, fields in entries:
                last_id = event_id
                yield f"id: {event_id}\nevent: message\ndata: {fields['data']}\n\n"


@router.get("/{public_key}/stream")
async def stream(
    request: Request,
    channel: ChannelDep,
    redis: RedisDep,
    origin: OriginHeader = None,
    session: SessionHeader = None,
    last_event_id: Annotated[str | None, Header(alias="Last-Event-ID")] = None,
) -> StreamingResponse:
    origin = origin or ""
    token = client_session(session, origin)
    client = client_ip(request)
    await enforce_limit(redis, f"widget-stream:{channel.id}:{client}", IP_PER_MINUTE, origin)
    start = last_event_id if last_event_id and EVENT_ID.match(last_event_id) else "0"
    return StreamingResponse(
        event_stream(redis, stream_key(channel.id, customer_id(token)), start, request),
        media_type="text/event-stream",
        headers={
            **cors_headers(origin),
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
