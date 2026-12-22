import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal, Protocol

import structlog
from sqlalchemy import select, text, update

from app.billing.alerts import owner_telegram
from app.channels.store import load_channel
from app.channels.types import ChannelConfig, ChannelError
from app.core.config import get_settings
from app.core.queue import Queue
from app.core.storage import Storage
from app.db.session import get_sessionmaker, tenant_session
from app.models import Channel, Post, Tenant

log = structlog.get_logger()

PUBLISH_POST = "publish_post"
STALLED_MINUTES = 10

PublishOutcome = Literal["published", "failed", "deferred", "stopped"]


class ChannelPoster(Protocol):
    async def post(
        self, channel: ChannelConfig, chat_id: str, text: str, photo: bytes | str | None
    ) -> str: ...


@dataclass(frozen=True)
class PublishDeps:
    poster: ChannelPoster
    storage: Storage
    now: Callable[[], datetime] | None = None


@dataclass(frozen=True)
class _Claimed:
    text: str
    platforms: list[str]
    image_key: str | None
    image_url: str | None
    post_chat: str | None
    channel_id: uuid.UUID | None


def post_text(body: str, hashtags: list[str]) -> str:
    tags = " ".join(hashtags)
    return f"{body.strip()}\n\n{tags}" if tags else body.strip()


def reminder_text(post_id: uuid.UUID, text: str) -> str:
    link = f"{get_settings().public_web_url.rstrip('/')}/posts?id={post_id}"
    return (
        "Пора выложить пост в Instagram. Сохраните картинку, скопируйте текст ниже "
        f"и опубликуйте. Пост в кабинете: {link}\n\n{text}"
    )


async def process_post(
    tenant_id: uuid.UUID, post_id: uuid.UUID, deps: PublishDeps
) -> PublishOutcome:
    """Пост сначала переходит в publishing в базе, потом уходит. Повторно не отправляется."""
    clock = deps.now or (lambda: datetime.now(UTC))
    now = clock()
    async with tenant_session(tenant_id) as session:
        post = await session.scalar(select(Post).where(Post.id == post_id).with_for_update())
        if post is None or post.status != "scheduled":
            return "stopped"
        if post.scheduled_at is not None and post.scheduled_at > now:
            return "deferred"
        tenant = await session.get(Tenant, tenant_id)
        post.updated_at = now
        if tenant is None or tenant.status == "suspended":
            post.status = "failed"
            post.error = "shop_suspended"
            return "failed"
        channel_id = await session.scalar(
            select(Channel.id)
            .where(Channel.type == "telegram", Channel.status == "active")
            .order_by(Channel.created_at)
            .limit(1)
        )
        post.status = "publishing"
        post.error = None
        claimed = _Claimed(
            text=post_text(post.body, post.hashtags),
            platforms=list(post.platforms),
            image_key=post.image_key if post.image_source in ("upload", "card") else None,
            image_url=post.image_url if post.image_source == "product" else None,
            post_chat=tenant.post_channel_chat_id,
            channel_id=channel_id,
        )

    external_id: str | None = None
    reminded = False
    errors: list[str] = []
    try:
        photo: bytes | str | None = claimed.image_url
        if claimed.image_key:
            photo = await deps.storage.get(claimed.image_key)

        if "telegram" in claimed.platforms:
            channel = await load_channel(claimed.channel_id) if claimed.channel_id else None
            if channel is None or not claimed.post_chat:
                errors.append("telegram_not_connected")
            else:
                try:
                    external_id = await deps.poster.post(
                        channel, claimed.post_chat, claimed.text, photo
                    )
                except ChannelError as exc:
                    log.warning("post.telegram_failed", post_id=str(post_id), error=str(exc))
                    errors.append("telegram_failed")

        if "instagram" in claimed.platforms:
            owner_channel, chats = await owner_telegram(tenant_id)
            if owner_channel is None or not chats:
                errors.append("owner_telegram_not_linked")
            else:
                for chat in chats:
                    try:
                        await deps.poster.post(
                            owner_channel, chat, reminder_text(post_id, claimed.text), photo
                        )
                        reminded = True
                    except ChannelError as exc:
                        log.warning("post.reminder_failed", post_id=str(post_id), error=str(exc))
                if not reminded:
                    errors.append("reminder_failed")
    except Exception:
        log.exception("post.publish_uncertain", post_id=str(post_id))
        errors.append("uncertain")

    finished = clock()
    succeeded = external_id is not None or reminded
    async with tenant_session(tenant_id) as session:
        row = await session.get(Post, post_id)
        if row is not None:
            row.status = "published" if succeeded else "failed"
            row.external_id = external_id
            row.reminded_at = finished if reminded else None
            row.published_at = finished if succeeded else None
            row.error = errors[0] if errors else None
            row.updated_at = finished
    return "published" if succeeded else "failed"


async def handle_due_posts(queue: Queue) -> int:
    """Подхватывает наступившие посты и помечает зависшие: им второй раз не отправляем."""
    async with get_sessionmaker()() as session:
        rows = list(
            await session.execute(
                text("SELECT tenant_id, post_id, status FROM due_posts(:minutes)"),
                {"minutes": STALLED_MINUTES},
            )
        )
    for row in rows:
        if row.status == "publishing":
            cutoff = datetime.now(UTC) - timedelta(minutes=STALLED_MINUTES)
            async with tenant_session(row.tenant_id) as session:
                await session.execute(
                    update(Post)
                    .where(
                        Post.id == row.post_id,
                        Post.status == "publishing",
                        Post.updated_at < cutoff,
                    )
                    .values(status="failed", error="uncertain", updated_at=datetime.now(UTC))
                )
            log.warning("post.marked_uncertain", post_id=str(row.post_id))
        else:
            await queue.enqueue(
                PUBLISH_POST,
                str(row.tenant_id),
                str(row.post_id),
                job_id=f"post:{row.post_id}:due",
            )
    return len(rows)
