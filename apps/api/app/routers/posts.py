import asyncio
import uuid
from collections.abc import Mapping
from datetime import UTC, date, datetime, timedelta
from pathlib import PurePath
from typing import Annotated

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from pydantic import BaseModel, ConfigDict, Field, field_validator
from redis.asyncio import Redis
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics.period import shop_timezone
from app.auth.deps import Principal, TenantDb, require_role
from app.catalog.photos import cabinet_image, load_photo
from app.channels.registry import get_adapters
from app.channels.store import load_channel
from app.channels.telegram import TelegramAdapter
from app.channels.types import ChannelAdapter, ChannelError
from app.core.images import ImageRejectedError
from app.core.queue import Queue, get_queue
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.core.storage import Storage, get_storage
from app.llm import LLM, LLMError, get_llm
from app.marketing.copy import CampaignTextRejectedError
from app.models import Channel, Post, Product, Tenant, User
from app.posts.images import (
    MAX_UPLOAD_BYTES,
    fetch_public_image,
    normalize_upload,
    render_card,
)
from app.posts.publisher import PUBLISH_POST
from app.posts.writer import PostLang, clean_hashtags, plan_week, write_post

router = APIRouter(prefix="/posts", tags=["posts"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
PostQueue = Annotated[Queue, Depends(get_queue)]
PostStorage = Annotated[Storage, Depends(get_storage)]
PostRedis = Annotated[Redis, Depends(get_redis)]

PLANS_PER_HOUR = 10
WRITES_PER_HOUR = 30
IMAGES_PER_HOUR = 60
CHANNEL_CHECKS_PER_HOUR = 20
MAX_RANGE_DAYS = 62
MAX_AHEAD_DAYS = 92
LIST_LIMIT = 300
EDITABLE = ("idea", "draft", "scheduled", "failed", "cancelled")
PLATFORMS = ("telegram", "instagram")


def _clean(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("must not be empty")
    return cleaned


class PostProduct(BaseModel):
    id: uuid.UUID
    name: str
    price: int | None
    image: str | None


class PostOut(BaseModel):
    id: uuid.UUID
    topic: str
    kind: str
    body: str
    hashtags: list[str]
    lang: str
    platforms: list[str]
    products: list[PostProduct]
    image_source: str | None
    image_url: str | None
    image_version: str | None
    scheduled_at: datetime | None
    status: str
    external_id: str | None
    reminded_at: datetime | None
    published_at: datetime | None
    error: str | None
    created_at: datetime
    updated_at: datetime


class PostList(BaseModel):
    items: list[PostOut]


class PostSettings(BaseModel):
    bot_connected: bool
    telegram_channel_title: str | None
    owner_telegram_linked: bool


class PostIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=2200)
    hashtags: list[str] = Field(default_factory=list, max_length=10)
    lang: PostLang = "ru"
    platforms: list[str] = Field(default_factory=list, max_length=2)
    product_ids: list[uuid.UUID] = Field(default_factory=list, max_length=5)
    scheduled_at: datetime | None = None

    @field_validator("topic")
    @classmethod
    def clean_topic(cls, value: str) -> str:
        return _clean(value)

    @field_validator("platforms")
    @classmethod
    def known_platforms(cls, value: list[str]) -> list[str]:
        if any(p not in PLATFORMS for p in value):
            raise ValueError("unknown platform")
        return list(dict.fromkeys(value))


class PostPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = Field(default=None, max_length=2200)
    hashtags: list[str] | None = Field(default=None, max_length=10)
    lang: PostLang | None = None
    platforms: list[str] | None = Field(default=None, max_length=2)
    product_ids: list[uuid.UUID] | None = Field(default=None, max_length=5)
    scheduled_at: datetime | None = None

    @field_validator("topic")
    @classmethod
    def clean_topic(cls, value: str | None) -> str | None:
        return None if value is None else _clean(value)

    @field_validator("platforms")
    @classmethod
    def known_platforms(cls, value: list[str] | None) -> list[str] | None:
        if value is not None and any(p not in PLATFORMS for p in value):
            raise ValueError("unknown platform")
        return None if value is None else list(dict.fromkeys(value))


class PlanIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: date | None = None
    count: int = Field(default=5, ge=1, le=7)
    lang: PostLang = "ru"


class WriteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lang: PostLang | None = None
    occasion: str = Field(default="", max_length=300)


class ProductImageIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_id: uuid.UUID


class ScheduleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scheduled_at: datetime
    platforms: list[str] = Field(min_length=1, max_length=2)

    @field_validator("platforms")
    @classmethod
    def known_platforms(cls, value: list[str]) -> list[str]:
        if any(p not in PLATFORMS for p in value):
            raise ValueError("unknown platform")
        return list(dict.fromkeys(value))


class PublishIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm: bool = False
    platforms: list[str] = Field(min_length=1, max_length=2)

    @field_validator("platforms")
    @classmethod
    def known_platforms(cls, value: list[str]) -> list[str]:
        if any(p not in PLATFORMS for p in value):
            raise ValueError("unknown platform")
        return list(dict.fromkeys(value))


class ChannelIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    channel: str = Field(min_length=2, max_length=64, pattern=r"^(@[A-Za-z0-9_]{4,}|-100\d{5,})$")


async def _products(db: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, Product]:
    if not ids:
        return {}
    return {p.id: p for p in await db.scalars(select(Product).where(Product.id.in_(ids)))}


def _out(post: Post, products: Mapping[uuid.UUID, Product]) -> PostOut:
    return PostOut(
        id=post.id,
        topic=post.topic,
        kind=post.kind,
        body=post.body,
        hashtags=list(post.hashtags),
        lang=post.lang,
        platforms=list(post.platforms),
        products=[
            PostProduct(
                id=p.id,
                name=p.name,
                price=p.price,
                image=cabinet_image(p.id, p.photo_key, p.images),
            )
            for pid in post.product_ids
            if (p := products.get(pid)) is not None
        ],
        image_source=post.image_source,
        image_url=post.image_url if post.image_source == "product" else None,
        image_version=PurePath(post.image_key).stem if post.image_key else None,
        scheduled_at=post.scheduled_at,
        status=post.status,
        external_id=post.external_id,
        reminded_at=post.reminded_at,
        published_at=post.published_at,
        error=post.error,
        created_at=post.created_at,
        updated_at=post.updated_at,
    )


async def _post_out(db: AsyncSession, post: Post) -> PostOut:
    await db.flush()
    await db.refresh(post)
    return _out(post, await _products(db, set(post.product_ids)))


async def _locked(db: AsyncSession, post_id: uuid.UUID, editable: bool = True) -> Post:
    post = await db.scalar(select(Post).where(Post.id == post_id).with_for_update())
    if post is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "post_not_found")
    if editable and post.status not in EDITABLE:
        raise HTTPException(status.HTTP_409_CONFLICT, "post_not_editable")
    return post


async def _active_bot(db: AsyncSession) -> uuid.UUID | None:
    return await db.scalar(
        select(Channel.id)
        .where(Channel.type == "telegram", Channel.status == "active")
        .order_by(Channel.created_at)
        .limit(1)
    )


async def _owner_linked(db: AsyncSession) -> bool:
    found = await db.scalar(
        select(User.id)
        .where(User.role == "owner", User.is_active, User.telegram_chat_id.is_not(None))
        .limit(1)
    )
    return found is not None


async def _check_ready(
    db: AsyncSession, tenant_id: uuid.UUID, post: Post, platforms: list[str]
) -> None:
    if not post.body.strip():
        raise HTTPException(status.HTTP_409_CONFLICT, "post_body_empty")
    bot = await _active_bot(db)
    if "telegram" in platforms:
        chat = await db.scalar(select(Tenant.post_channel_chat_id).where(Tenant.id == tenant_id))
        if bot is None or not chat:
            raise HTTPException(status.HTTP_409_CONFLICT, "post_channel_not_connected")
    if "instagram" in platforms:
        if post.image_source is None:
            raise HTTPException(status.HTTP_409_CONFLICT, "post_image_required")
        if bot is None or not await _owner_linked(db):
            raise HTTPException(status.HTTP_409_CONFLICT, "post_owner_not_linked")


def _own_user(principal: Principal) -> uuid.UUID | None:
    return None if principal.actor_id else principal.user_id


@router.get("")
async def list_posts(
    principal: Member,
    db: TenantDb,
    start: Annotated[date | None, Query()] = None,
    end: Annotated[date | None, Query()] = None,
) -> PostList:
    tz_name = await db.scalar(select(Tenant.timezone).where(Tenant.id == principal.tenant_id))
    zone = shop_timezone(tz_name)
    today = datetime.now(UTC).astimezone(zone).date()
    first = start or today - timedelta(days=7)
    last = end or first + timedelta(days=38)
    if last < first or (last - first).days > MAX_RANGE_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "range_invalid")
    lower = datetime.combine(first, datetime.min.time(), tzinfo=zone)
    upper = datetime.combine(last + timedelta(days=1), datetime.min.time(), tzinfo=zone)
    rows = list(
        await db.scalars(
            select(Post)
            .where(
                or_(
                    Post.scheduled_at.is_(None),
                    (Post.scheduled_at >= lower) & (Post.scheduled_at < upper),
                )
            )
            .order_by(Post.scheduled_at.asc().nulls_last(), Post.created_at.asc())
            .limit(LIST_LIMIT)
        )
    )
    products = await _products(db, {pid for post in rows for pid in post.product_ids})
    return PostList(items=[_out(post, products) for post in rows])


@router.get("/settings")
async def post_settings(principal: Member, db: TenantDb) -> PostSettings:
    title = await db.scalar(
        select(Tenant.post_channel_title).where(Tenant.id == principal.tenant_id)
    )
    return PostSettings(
        bot_connected=await _active_bot(db) is not None,
        telegram_channel_title=title,
        owner_telegram_linked=await _owner_linked(db),
    )


@router.put("/telegram-channel")
async def connect_channel(
    body: ChannelIn,
    principal: Owner,
    db: TenantDb,
    redis: PostRedis,
    adapters: Annotated[Mapping[str, ChannelAdapter], Depends(get_adapters)],
) -> PostSettings:
    await limit(redis, f"rl:post-channel:{principal.tenant_id}", CHANNEL_CHECKS_PER_HOUR, 3600)
    bot_id = await _active_bot(db)
    config = await load_channel(bot_id) if bot_id else None
    adapter = adapters.get("telegram")
    if config is None or not isinstance(adapter, TelegramAdapter):
        raise HTTPException(status.HTTP_409_CONFLICT, "telegram_bot_missing")
    try:
        found = await adapter.post_channel(config, body.channel)
    except ChannelError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "post_channel_not_found"
        ) from exc
    if not found.can_post:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "post_channel_no_rights")
    tenant = await db.get(Tenant, principal.tenant_id)
    if tenant is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "tenant_not_found")
    tenant.post_channel_chat_id = found.chat_id
    tenant.post_channel_title = found.title[:200]
    await db.flush()
    return await post_settings(principal, db)


@router.delete("/telegram-channel")
async def disconnect_channel(principal: Owner, db: TenantDb) -> PostSettings:
    tenant = await db.get(Tenant, principal.tenant_id)
    if tenant is not None:
        tenant.post_channel_chat_id = None
        tenant.post_channel_title = None
        await db.flush()
    return await post_settings(principal, db)


@router.post("/plan", status_code=status.HTTP_201_CREATED)
async def make_plan(
    body: PlanIn,
    principal: Owner,
    db: TenantDb,
    redis: PostRedis,
    llm: Annotated[LLM | None, Depends(get_llm)],
) -> PostList:
    if llm is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "llm_unavailable")
    await limit(redis, f"rl:post-plan:{principal.tenant_id}", PLANS_PER_HOUR, 3600)
    tz_name = await db.scalar(select(Tenant.timezone).where(Tenant.id == principal.tenant_id))
    today = datetime.now(UTC).astimezone(shop_timezone(tz_name)).date()
    start = body.start or today
    if start < today or start > today + timedelta(days=MAX_AHEAD_DAYS):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "plan_start_invalid")
    try:
        posts = await plan_week(
            db,
            principal.tenant_id,
            llm,
            start=start,
            count=body.count,
            lang=body.lang,
            created_by=_own_user(principal),
        )
    except (LLMError, ValueError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "llm_failed") from exc
    products = await _products(db, {pid for post in posts for pid in post.product_ids})
    for post in posts:
        await db.refresh(post)
    return PostList(items=[_out(post, products) for post in posts])


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_post(body: PostIn, principal: Owner, db: TenantDb) -> PostOut:
    products = await _products(db, set(body.product_ids))
    post = Post(
        tenant_id=principal.tenant_id,
        topic=body.topic,
        body=body.body.strip(),
        hashtags=clean_hashtags(body.hashtags),
        lang=body.lang,
        platforms=body.platforms,
        product_ids=[pid for pid in body.product_ids if pid in products],
        scheduled_at=body.scheduled_at,
        status="draft" if body.body.strip() else "idea",
        created_by=_own_user(principal),
    )
    db.add(post)
    return await _post_out(db, post)


@router.get("/{post_id}")
async def get_post(post_id: uuid.UUID, principal: Member, db: TenantDb) -> PostOut:
    post = await db.get(Post, post_id)
    if post is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "post_not_found")
    return _out(post, await _products(db, set(post.product_ids)))


@router.patch("/{post_id}")
async def update_post(
    post_id: uuid.UUID, body: PostPatch, principal: Owner, db: TenantDb
) -> PostOut:
    post = await _locked(db, post_id)
    fields = body.model_fields_set
    if body.topic is not None:
        post.topic = body.topic
    if body.body is not None:
        post.body = body.body.strip()
    if body.hashtags is not None:
        post.hashtags = clean_hashtags(body.hashtags)
    if body.lang is not None:
        post.lang = body.lang
    if body.platforms is not None:
        post.platforms = body.platforms
    if body.product_ids is not None:
        products = await _products(db, set(body.product_ids))
        post.product_ids = [pid for pid in body.product_ids if pid in products]
    if "scheduled_at" in fields:
        post.scheduled_at = body.scheduled_at
    if post.status == "scheduled":
        post.status = "draft"
    if post.status == "idea" and post.body:
        post.status = "draft"
    post.updated_at = datetime.now(UTC)
    return await _post_out(db, post)


@router.delete("/{post_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_post(post_id: uuid.UUID, principal: Owner, db: TenantDb) -> Response:
    post = await _locked(db, post_id)
    await db.delete(post)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{post_id}/write")
async def write_text(
    post_id: uuid.UUID,
    body: WriteIn,
    principal: Owner,
    db: TenantDb,
    redis: PostRedis,
    llm: Annotated[LLM | None, Depends(get_llm)],
) -> PostOut:
    if llm is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "llm_unavailable")
    await limit(redis, f"rl:post-write:{principal.tenant_id}", WRITES_PER_HOUR, 3600)
    post = await _locked(db, post_id)
    lang: PostLang = body.lang or ("kk" if post.lang == "kk" else "ru")
    try:
        written = await write_post(
            db, principal.tenant_id, llm, post=post, lang=lang, occasion=body.occasion.strip()
        )
    except CampaignTextRejectedError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "post_text_invalid") from exc
    except (LLMError, ValueError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "llm_failed") from exc
    post.body = written.text
    post.hashtags = written.hashtags
    post.lang = lang
    if post.status in ("idea", "scheduled"):
        post.status = "draft"
    post.updated_at = datetime.now(UTC)
    return await _post_out(db, post)


async def _store_image(
    storage: Storage, tenant_id: uuid.UUID, post: Post, data: bytes, source: str
) -> None:
    key = f"posts/{tenant_id}/{post.id}/{uuid.uuid4().hex}.jpg"
    await storage.put(key, data, "image/jpeg")
    post.image_source = source
    post.image_key = key
    post.image_url = None
    post.updated_at = datetime.now(UTC)


@router.post("/{post_id}/image/product")
async def use_product_image(
    post_id: uuid.UUID,
    body: ProductImageIn,
    principal: Owner,
    db: TenantDb,
    storage: PostStorage,
) -> PostOut:
    post = await _locked(db, post_id)
    product = await db.get(Product, body.product_id)
    own = await load_photo(storage, product.photo_key) if product and product.photo_key else None
    if own:
        # Копия: пост не должен потерять картинку, когда фото товара заменят.
        await _store_image(storage, principal.tenant_id, post, own, "upload")
        return await _post_out(db, post)
    if product is None or not product.images:
        raise HTTPException(status.HTTP_409_CONFLICT, "product_image_missing")
    post.image_source = "product"
    post.image_url = product.images[0]
    post.image_key = None
    post.updated_at = datetime.now(UTC)
    return await _post_out(db, post)


@router.post("/{post_id}/image/upload")
async def upload_image(
    post_id: uuid.UUID,
    principal: Owner,
    db: TenantDb,
    redis: PostRedis,
    storage: PostStorage,
    file: Annotated[UploadFile, File()],
) -> PostOut:
    await limit(redis, f"rl:post-image:{principal.tenant_id}", IMAGES_PER_HOUR, 3600)
    post = await _locked(db, post_id)
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    try:
        jpeg = await asyncio.to_thread(normalize_upload, data)
    except ImageRejectedError as exc:
        code = (
            status.HTTP_413_CONTENT_TOO_LARGE
            if str(exc) == "image_too_large"
            else status.HTTP_415_UNSUPPORTED_MEDIA_TYPE
        )
        raise HTTPException(code, str(exc)) from exc
    await _store_image(storage, principal.tenant_id, post, jpeg, "upload")
    return await _post_out(db, post)


@router.post("/{post_id}/image/card")
async def make_card(
    post_id: uuid.UUID,
    body: ProductImageIn,
    principal: Owner,
    db: TenantDb,
    redis: PostRedis,
    storage: PostStorage,
) -> PostOut:
    await limit(redis, f"rl:post-image:{principal.tenant_id}", IMAGES_PER_HOUR, 3600)
    post = await _locked(db, post_id)
    product = await db.get(Product, body.product_id)
    if product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "product_not_found")
    shop_name = await db.scalar(select(Tenant.name).where(Tenant.id == principal.tenant_id))
    photo: bytes | None = None
    if post.image_source == "upload" and post.image_key:
        photo = await storage.get(post.image_key)
    elif product.photo_key:
        photo = await load_photo(storage, product.photo_key)
    elif product.images:
        try:
            photo = await fetch_public_image(product.images[0])
        except ImageRejectedError:
            photo = None
    card = await asyncio.to_thread(
        render_card, name=product.name, price=product.price, shop_name=shop_name or "", photo=photo
    )
    await _store_image(storage, principal.tenant_id, post, card, "card")
    return await _post_out(db, post)


@router.delete("/{post_id}/image")
async def remove_image(post_id: uuid.UUID, principal: Owner, db: TenantDb) -> PostOut:
    post = await _locked(db, post_id)
    post.image_source = None
    post.image_key = None
    post.image_url = None
    post.updated_at = datetime.now(UTC)
    return await _post_out(db, post)


@router.get("/{post_id}/image", response_class=Response)
async def get_image(
    post_id: uuid.UUID, principal: Member, db: TenantDb, storage: PostStorage
) -> Response:
    post = await db.get(Post, post_id)
    if post is None or not post.image_key:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "post_image_missing")
    data = await storage.get(post.image_key)
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={
            "Cache-Control": "private, max-age=86400",
            "Content-Disposition": f'inline; filename="post-{post.id}.jpg"',
        },
    )


def _enqueue(
    background: BackgroundTasks, queue: Queue, tenant_id: uuid.UUID, post: Post, now: datetime
) -> None:
    at = post.scheduled_at or now
    delay = max(0.0, (at - now).total_seconds())
    background.add_task(
        queue.enqueue,
        PUBLISH_POST,
        str(tenant_id),
        str(post.id),
        job_id=f"post:{post.id}:{int(at.timestamp())}",
        defer_by=delay or None,
    )


@router.post("/{post_id}/schedule")
async def schedule_post(
    post_id: uuid.UUID,
    body: ScheduleIn,
    principal: Owner,
    db: TenantDb,
    queue: PostQueue,
    background: BackgroundTasks,
) -> PostOut:
    post = await _locked(db, post_id)
    now = datetime.now(UTC)
    at = body.scheduled_at
    latest = now + timedelta(days=MAX_AHEAD_DAYS)
    if at.tzinfo is None or at < now - timedelta(minutes=1) or at > latest:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "post_time_invalid")
    await _check_ready(db, principal.tenant_id, post, body.platforms)
    post.platforms = body.platforms
    post.scheduled_at = at
    post.status = "scheduled"
    post.error = None
    post.updated_at = now
    _enqueue(background, queue, principal.tenant_id, post, now)
    return await _post_out(db, post)


@router.post("/{post_id}/publish")
async def publish_now(
    post_id: uuid.UUID,
    body: PublishIn,
    principal: Owner,
    db: TenantDb,
    queue: PostQueue,
    background: BackgroundTasks,
) -> PostOut:
    if not body.confirm:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "post_confirm_required")
    post = await _locked(db, post_id)
    await _check_ready(db, principal.tenant_id, post, body.platforms)
    now = datetime.now(UTC)
    post.platforms = body.platforms
    post.scheduled_at = now
    post.status = "scheduled"
    post.error = None
    post.updated_at = now
    _enqueue(background, queue, principal.tenant_id, post, now)
    return await _post_out(db, post)


@router.post("/{post_id}/cancel")
async def cancel_post(post_id: uuid.UUID, principal: Owner, db: TenantDb) -> PostOut:
    post = await _locked(db, post_id, editable=False)
    if post.status != "scheduled":
        raise HTTPException(status.HTTP_409_CONFLICT, "post_not_cancellable")
    post.status = "cancelled"
    post.updated_at = datetime.now(UTC)
    return await _post_out(db, post)
