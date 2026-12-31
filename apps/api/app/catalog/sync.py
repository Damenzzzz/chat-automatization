"""Обновление каталога из Google Таблицы по расписанию."""

import asyncio
import hashlib
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import structlog
from sqlalchemy import exists, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.stock import goods
from app.catalog.gsheet import SheetError, SheetRef, download_csv
from app.catalog.ingest import Progress, ingest
from app.catalog.mapping import validate_mapping
from app.catalog.reader import FileFormatError, preview
from app.core.config import get_settings
from app.core.storage import Storage
from app.db.session import get_sessionmaker, tenant_session
from app.models import CatalogSource, IngestJob, Notification, Product

log = structlog.get_logger()

SYNC_SHEET = "sync_sheet"
EVERY_MINUTES = 30
KIND = "catalog_sync"

# Пропало столько товаров разом — похоже на ошибку в таблице, решает владелец.
ASK_FROM = 5
ASK_SHARE = 30

BUSY = timedelta(minutes=30)
DOWNLOAD_FAILED = "sheet_download_failed"
COLUMNS_CHANGED = "sheet_columns_changed"
IMPORT_FAILED = "sheet_import_failed"

ERROR_TEXTS = {
    "sheet_not_public": (
        "Google Таблица с товарами больше не открывается по ссылке. "
        "Верните доступ «Все, у кого есть ссылка»."
    ),
    "file_too_large": "Google Таблица с товарами стала больше 20 МБ. Уберите лишнее.",
    COLUMNS_CHANGED: (
        "В Google Таблице с товарами переименовали или удалили колонку. "
        "Загрузите таблицу заново и проверьте колонки."
    ),
}
OTHER_ERROR = (
    "Google Таблицу с товарами не получилось прочитать. Проверьте, всё ли в ней в порядке."
)

Notify = Callable[[uuid.UUID, str], Awaitable[object]]


@dataclass(frozen=True)
class Missing:
    hidden: int = 0
    pending: int = 0
    asked_before: bool = False


async def due_syncs() -> list[tuple[uuid.UUID, uuid.UUID]]:
    async with get_sessionmaker()() as session:
        rows = await session.execute(
            text("SELECT tenant_id, source_id FROM due_catalog_syncs(:every)"),
            {"every": EVERY_MINUTES},
        )
        return [(row.tenant_id, row.source_id) for row in rows]


def needs_decision(missing: int, total: int) -> bool:
    return missing >= ASK_FROM and missing * 100 > total * ASK_SHARE


async def settle_missing(
    session: AsyncSession, source_id: uuid.UUID, progress: Progress
) -> Missing:
    """Скрывает товары, которых больше нет в таблице, или оставляет решение владельцу."""
    if progress.truncated:
        return Missing()
    rows = (
        await session.execute(
            select(Product.id, Product.sku_norm, Product.name_hash, Product.missing_since).where(
                Product.source_id == source_id, Product.is_active.is_(True)
            )
        )
    ).all()
    gone = [
        row
        for row in rows
        if row.id not in progress.touched
        and ("sku", row.sku_norm) not in progress.unread
        and ("name", row.name_hash) not in progress.unread
    ]
    if not gone:
        return Missing()
    now = datetime.now(UTC)
    ask = needs_decision(len(gone), len(rows))
    values: dict[str, Any] = {"missing_since": func.coalesce(Product.missing_since, now)}
    if not ask:
        values["is_active"] = False
    for start in range(0, len(gone), 1000):
        ids = [row.id for row in gone[start : start + 1000]]
        await session.execute(update(Product).where(Product.id.in_(ids)).values(values))
    asked = any(row.missing_since is not None for row in gone)
    return Missing(pending=len(gone), asked_before=asked) if ask else Missing(hidden=len(gone))


async def _tell(
    tenant_id: uuid.UUID, message: str, details: dict[str, object], notify: Notify
) -> None:
    async with tenant_session(tenant_id) as session:
        session.add(Notification(tenant_id=tenant_id, kind=KIND, text=message, details=details))
    await notify(tenant_id, message)


async def _fail(tenant_id: uuid.UUID, source_id: uuid.UUID, code: str, notify: Notify) -> str:
    async with tenant_session(tenant_id) as session:
        source = await session.get_one(CatalogSource, source_id, with_for_update=True)
        repeated = source.sync_error == code
        source.sync_error, source.checked_at = code, datetime.now(UTC)
    log.warning("catalog.sync.failed", tenant_id=str(tenant_id), error=code)
    if not repeated and code != DOWNLOAD_FAILED:
        tail = " Товары в каталоге остались прежними."
        await _tell(tenant_id, ERROR_TEXTS.get(code, OTHER_ERROR) + tail, {"error": code}, notify)
    return code


async def _busy(session: AsyncSession) -> bool:
    running = exists().where(
        IngestJob.status.in_(("queued", "running")),
        IngestJob.updated_at > datetime.now(UTC) - BUSY,
    )
    return bool(await session.scalar(select(running)))


async def sync_sheet(
    tenant_id: uuid.UUID,
    source_id: uuid.UUID,
    http: httpx.AsyncClient,
    storage: Storage,
    notify: Notify,
    *,
    force: bool = False,
) -> str:
    """Возвращает `done`, `unchanged`, `skipped`, `busy` или код ошибки."""
    async with tenant_session(tenant_id) as session:
        source = await session.get(CatalogSource, source_id)
        if source is None or source.type != "gsheet" or not (source.auto_sync or force):
            return "skipped"
        if await _busy(session):
            return "busy"
        ref = SheetRef(str(source.config["sheet_id"]), str(source.config["gid"]))
        mapping = {column: field for column, field in source.column_map.items() if field}
        known_hash = source.file_hash

    try:
        data = await download_csv(http, ref, get_settings().catalog_max_upload_bytes)
    except SheetError as exc:
        return await _fail(tenant_id, source_id, str(exc), notify)
    except httpx.HTTPError:
        return await _fail(tenant_id, source_id, DOWNLOAD_FAILED, notify)

    file_hash = hashlib.sha256(data).hexdigest()
    if file_hash == known_hash and not force:
        await _checked(tenant_id, source_id, file_hash)
        return "unchanged"
    try:
        headers, _ = await asyncio.to_thread(preview, data, "csv")
    except FileFormatError as exc:
        return await _fail(tenant_id, source_id, str(exc), notify)
    if validate_mapping(headers, mapping):
        return await _fail(tenant_id, source_id, COLUMNS_CHANGED, notify)

    job_id = uuid.uuid4()
    key = f"tenants/{tenant_id}/catalog/{job_id}.csv"
    await storage.put(key, data, "text/csv")
    async with tenant_session(tenant_id) as session:
        session.add(
            IngestJob(
                id=job_id,
                tenant_id=tenant_id,
                source_id=source_id,
                status="queued",
                file_key=key,
                file_name=f"gsheet-{ref.sheet_id[:8]}-{ref.gid}.csv",
                file_type="csv",
            )
        )
    progress = await ingest(tenant_id, job_id, storage, sync=True)
    await storage.delete(key)
    if progress.failed:
        return await _fail(tenant_id, source_id, IMPORT_FAILED, notify)

    async with tenant_session(tenant_id) as session:
        missing = await settle_missing(session, source_id, progress)
    await _checked(tenant_id, source_id, file_hash)
    log.info(
        "catalog.sync.done",
        tenant_id=str(tenant_id),
        created=progress.stats.created,
        updated=progress.stats.updated,
        hidden=missing.hidden,
        pending=missing.pending,
    )
    if missing.pending and not missing.asked_before:
        await _tell(
            tenant_id,
            f"Из Google Таблицы пропало: {goods(missing.pending)}. "
            "Бот пока продолжает их предлагать. "
            "Откройте «Товары» и решите: скрыть их или оставить.",
            {"pending": missing.pending},
            notify,
        )
    return "done"


async def _checked(tenant_id: uuid.UUID, source_id: uuid.UUID, file_hash: str) -> None:
    async with tenant_session(tenant_id) as session:
        await session.execute(
            update(CatalogSource)
            .where(CatalogSource.id == source_id)
            .values(checked_at=datetime.now(UTC), sync_error=None, file_hash=file_hash)
        )
