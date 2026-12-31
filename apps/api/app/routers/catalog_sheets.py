import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import func, select, update

from app.auth.deps import Principal, TenantDb, require_role
from app.catalog.sync import SYNC_SHEET
from app.core.queue import Queue, get_queue
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.models import CatalogSource, IngestJob, Product

router = APIRouter(prefix="/catalog/sheets", tags=["catalog"])

Editor = Annotated[Principal, Depends(require_role("owner", "manager"))]
SheetQueue = Annotated[Queue, Depends(get_queue)]

SYNCS_PER_HOUR = 20
SHOWN_NAMES = 5
SHOWN_ERRORS = 20


class SheetOut(BaseModel):
    id: uuid.UUID
    url: str
    auto_sync: bool
    checked_at: datetime | None
    updated_at: datetime | None
    error: str | None
    products: int
    hidden: int
    pending: int
    pending_names: list[str]
    skipped: int
    skipped_rows: list[dict[str, Any]]


class SheetPatch(BaseModel):
    auto_sync: bool


class MissingIn(BaseModel):
    action: Literal["hide", "keep"]


class SyncOut(BaseModel):
    status: str


PENDING = Product.is_active.is_(True) & Product.missing_since.is_not(None)


async def _sheet(db: TenantDb, sheet_id: uuid.UUID, *, lock: bool = False) -> CatalogSource:
    source = await db.get(CatalogSource, sheet_id, with_for_update=lock or None)
    if source is None or source.type != "gsheet" or not source.column_map:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "source_not_found")
    return source


async def _out(db: TenantDb, source: CatalogSource) -> SheetOut:
    mine = Product.source_id == source.id
    counts = (
        await db.execute(
            select(
                func.count().filter(Product.is_active.is_(True)),
                func.count().filter(
                    Product.is_active.is_(False) & Product.missing_since.is_not(None)
                ),
                func.count().filter(PENDING),
            ).where(mine)
        )
    ).one()
    names = await db.scalars(
        select(Product.name).where(mine, PENDING).order_by(Product.name).limit(SHOWN_NAMES)
    )
    job = await db.scalar(
        select(IngestJob)
        .where(IngestJob.source_id == source.id, IngestJob.status == "done")
        .order_by(IngestJob.created_at.desc())
        .limit(1)
    )
    return SheetOut(
        id=source.id,
        url=str(source.config.get("url", "")),
        auto_sync=source.auto_sync,
        checked_at=source.checked_at,
        updated_at=source.last_sync_at,
        error=source.sync_error,
        products=counts[0],
        hidden=counts[1],
        pending=counts[2],
        pending_names=list(names),
        skipped=int((job.stats or {}).get("errors", 0)) if job else 0,
        skipped_rows=(job.errors or [])[:SHOWN_ERRORS] if job else [],
    )


@router.get("")
async def list_sheets(principal: Editor, db: TenantDb) -> list[SheetOut]:
    sources = await db.scalars(
        select(CatalogSource)
        .where(CatalogSource.type == "gsheet", CatalogSource.last_sync_at.is_not(None))
        .order_by(CatalogSource.last_sync_at.desc())
    )
    latest: dict[tuple[str, str], CatalogSource] = {}
    for source in sources:
        key = (str(source.config.get("sheet_id")), str(source.config.get("gid")))
        latest.setdefault(key, source)
    return [await _out(db, source) for source in latest.values()]


@router.patch("/{sheet_id}")
async def update_sheet(
    sheet_id: uuid.UUID, body: SheetPatch, principal: Editor, db: TenantDb
) -> SheetOut:
    source = await _sheet(db, sheet_id, lock=True)
    source.auto_sync = body.auto_sync
    if body.auto_sync:
        source.checked_at = None
    await db.flush()
    return await _out(db, source)


@router.post("/{sheet_id}/sync", status_code=status.HTTP_202_ACCEPTED)
async def sync_now(
    sheet_id: uuid.UUID,
    principal: Editor,
    db: TenantDb,
    queue: SheetQueue,
    redis: Annotated[Any, Depends(get_redis)],
    background: BackgroundTasks,
) -> SyncOut:
    source = await _sheet(db, sheet_id)
    await limit(redis, f"rl:sheet-sync:{principal.tenant_id}", SYNCS_PER_HOUR, 3600)
    background.add_task(
        queue.enqueue,
        SYNC_SHEET,
        str(principal.tenant_id),
        str(source.id),
        True,
        job_id=f"sheet:{source.id}",
    )
    return SyncOut(status="queued")


@router.post("/{sheet_id}/missing")
async def decide_missing(
    sheet_id: uuid.UUID, body: MissingIn, principal: Editor, db: TenantDb
) -> SheetOut:
    """Скрыть пропавшие из таблицы товары или оставить их — уже как заведённые вручную."""
    source = await _sheet(db, sheet_id, lock=True)
    values: dict[str, Any] = (
        {"is_active": False}
        if body.action == "hide"
        else {"missing_since": None, "source_id": None}
    )
    await db.execute(
        update(Product)
        .where(Product.source_id == source.id, PENDING)
        .values(**values, updated_at=datetime.now(UTC))
    )
    return await _out(db, source)
