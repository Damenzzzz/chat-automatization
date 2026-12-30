"""Фото покупателей: проверка, хранение и срок жизни."""

import asyncio
import uuid
from collections.abc import Sequence
from datetime import timedelta
from typing import Any

import structlog
from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.images import ImageRejectedError, open_image, to_jpeg
from app.core.storage import Storage
from app.db.session import get_sessionmaker, tenant_session
from app.models import Photo

log = structlog.get_logger()

PHOTO_MAX_BYTES = 10 * 1024 * 1024
PHOTO_SIDE = 1600
PHOTOS_PER_HOUR = 40
SWEEP_LIMIT = 5000
STORAGE_ERRORS = (BotoCoreError, ClientError, KeyError)

_decoding = asyncio.Semaphore(2)


class PhotoError(Exception):
    pass


def photo_id_for(*parts: object) -> uuid.UUID:
    """Повтор того же сообщения не создаёт второе фото."""
    return uuid.uuid5(uuid.NAMESPACE_OID, "photo:" + ":".join(str(p) for p in parts))


def _clean(data: bytes) -> tuple[bytes, int, int]:
    image = open_image(data, PHOTO_MAX_BYTES)
    image.thumbnail((PHOTO_SIDE, PHOTO_SIDE))
    return to_jpeg(image), image.width, image.height


async def save_photo(
    storage: Storage,
    tenant_id: uuid.UUID,
    photo_id: uuid.UUID,
    data: bytes,
    conversation_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    async with _decoding:
        jpeg, width, height = await asyncio.to_thread(_clean, data)
    key = f"photos/{tenant_id}/{photo_id}.jpg"
    # Строка раньше файла: файл без строки уборка не найдёт.
    async with tenant_session(tenant_id) as session:
        await session.execute(
            insert(Photo)
            .values(
                id=photo_id,
                tenant_id=tenant_id,
                conversation_id=conversation_id,
                storage_key=key,
                width=width,
                height=height,
                size_bytes=len(jpeg),
            )
            .on_conflict_do_nothing(index_elements=[Photo.id])
        )
    try:
        await storage.put(key, jpeg, "image/jpeg")
    except STORAGE_ERRORS as exc:
        log.warning("photo.store_failed", photo_id=str(photo_id), error=type(exc).__name__)
        raise PhotoError("storage_unavailable") from None
    return {"kind": "image", "photo_id": str(photo_id), "width": width, "height": height}


async def attach_photos(
    session: AsyncSession, conversation_id: uuid.UUID, items: Sequence[dict[str, Any]]
) -> None:
    ids = [uuid.UUID(i["photo_id"]) for i in items if i.get("photo_id")]
    if ids:
        await session.execute(
            update(Photo)
            .where(Photo.id.in_(ids), Photo.conversation_id.is_(None))
            .values(conversation_id=conversation_id)
        )


async def too_many_photos(session: AsyncSession, conversation_id: uuid.UUID) -> bool:
    count = await session.scalar(
        select(func.count(Photo.id)).where(
            Photo.conversation_id == conversation_id,
            Photo.created_at >= func.now() - timedelta(hours=1),
        )
    )
    return int(count or 0) >= PHOTOS_PER_HOUR


async def read_photo(storage: Storage, tenant_id: uuid.UUID, photo_id: uuid.UUID) -> bytes:
    async with tenant_session(tenant_id) as session:
        key = await session.scalar(select(Photo.storage_key).where(Photo.id == photo_id))
    if key is None:
        raise PhotoError("photo_not_found")
    try:
        return await storage.get(key)
    except STORAGE_ERRORS as exc:
        log.warning("photo.read_failed", photo_id=str(photo_id), error=type(exc).__name__)
        raise PhotoError("storage_unavailable") from None


async def purge_photos(storage: Storage, keep_days: int) -> int:
    """Старые фото и фото без диалога: сначала файл, потом строка."""
    async with get_sessionmaker()() as session, session.begin():
        rows = (
            await session.execute(
                text("SELECT * FROM expired_photos(:days, :limit)"),
                {"days": keep_days, "limit": SWEEP_LIMIT},
            )
        ).all()
    removed = 0
    for row in rows:
        try:
            await storage.delete(row.storage_key)
        except STORAGE_ERRORS as exc:
            log.warning("photo.delete_failed", photo_id=str(row.id), error=type(exc).__name__)
            continue
        async with tenant_session(row.tenant_id) as session:
            await session.execute(delete(Photo).where(Photo.id == row.id))
        removed += 1
    return removed


__all__ = [
    "PHOTO_MAX_BYTES",
    "ImageRejectedError",
    "PhotoError",
    "attach_photos",
    "photo_id_for",
    "purge_photos",
    "read_photo",
    "save_photo",
    "too_many_photos",
]
