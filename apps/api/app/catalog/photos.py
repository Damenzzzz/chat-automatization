"""Своё фото товара: хранится отдельно от ссылок из файла, импорт его не трогает."""

import uuid
from collections.abc import Sequence

import structlog
from fastapi import Response

from app.core.storage import Storage
from app.models import Product
from app.photos import STORAGE_ERRORS, PhotoError, clean_photo

log = structlog.get_logger()

UPLOADS_PER_HOUR = 600


def photo_version(key: str | None) -> str | None:
    return key.rsplit("/", 1)[-1].removesuffix(".jpg") if key else None


def cabinet_image(product_id: uuid.UUID, key: str | None, images: Sequence[str]) -> str | None:
    """Своё фото — путь внутри API (кабинет добавит /api), иначе ссылка из файла."""
    if key:
        return f"/products/{product_id}/photo?v={photo_version(key)}"
    return images[0] if images else None


async def store_photo(storage: Storage, product: Product, data: bytes) -> str | None:
    """Ставит новое фото и отдаёт ключ прежнего. Имя файла всегда новое: старое лежит в кэшах."""
    jpeg, _, _ = await clean_photo(data)
    key = f"tenants/{product.tenant_id}/products/{product.id}/{uuid.uuid4().hex}.jpg"
    try:
        await storage.put(key, jpeg, "image/jpeg")
    except STORAGE_ERRORS as exc:
        log.warning("product.photo_store_failed", error=type(exc).__name__)
        raise PhotoError("storage_unavailable") from None
    previous, product.photo_key = product.photo_key, key
    return previous


async def load_photo(storage: Storage, key: str) -> bytes | None:
    try:
        return await storage.get(key)
    except STORAGE_ERRORS as exc:
        log.warning("product.photo_load_failed", error=type(exc).__name__)
        return None


async def drop_photo(storage: Storage, key: str) -> None:
    try:
        await storage.delete(key)
    except STORAGE_ERRORS as exc:
        log.warning("product.photo_delete_failed", error=type(exc).__name__)


def photo_response(data: bytes, scope: str) -> Response:
    """Адрес содержит версию, поэтому кэш можно держать долго."""
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={
            "Cache-Control": f"{scope}, max-age=2592000, immutable",
            "X-Content-Type-Options": "nosniff",
        },
    )
