import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import ColumnElement, delete, func, or_, select, update

from app.auth.deps import Principal, TenantDb, require_role
from app.catalog.embedding_text import kb_text
from app.core.queue import Queue, get_queue
from app.models import KbChunk

router = APIRouter(prefix="/kb", tags=["kb"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
MANUAL_SOURCE = "manual"
TITLE_LIMIT = 200
TEXT_LIMIT = 4000


class KbItem(BaseModel):
    id: uuid.UUID
    title: str | None
    text: str
    source: str
    created_at: datetime
    updated_at: datetime
    indexing: bool


class KbList(BaseModel):
    total: int
    items: list[KbItem]


class KbCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, max_length=TITLE_LIMIT)
    text: str = Field(min_length=1, max_length=TEXT_LIMIT)


class KbPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, max_length=TITLE_LIMIT)
    text: str | None = Field(default=None, max_length=TEXT_LIMIT)


COLUMNS = (
    KbChunk.id,
    KbChunk.title,
    KbChunk.text,
    KbChunk.source,
    KbChunk.created_at,
    KbChunk.updated_at,
    (KbChunk.embedding.is_(None) | KbChunk.embedding_stale.is_(True)).label("indexing"),
)


def _clean_title(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def _enqueue_reindex(background: BackgroundTasks, queue: Queue, tenant_id: uuid.UUID) -> None:
    background.add_task(
        queue.enqueue,
        "reindex_embeddings",
        str(tenant_id),
        job_id=f"reindex:{tenant_id}",
    )


@router.get("")
async def list_kb(
    principal: Member,
    db: TenantDb,
    q: Annotated[str | None, Query(max_length=200)] = None,
    source: Annotated[str | None, Query(max_length=100)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> KbList:
    where: list[ColumnElement[bool]] = []
    if q and q.strip():
        needle = q.strip()
        where.append(
            or_(
                KbChunk.title.icontains(needle, autoescape=True),
                KbChunk.text.icontains(needle, autoescape=True),
            )
        )
    if source and source.strip():
        where.append(KbChunk.source == source.strip())
    total = await db.scalar(select(func.count()).select_from(KbChunk).where(*where))
    rows = await db.execute(
        select(*COLUMNS)
        .where(*where)
        .order_by(KbChunk.updated_at.desc(), KbChunk.id)
        .limit(limit)
        .offset(offset)
    )
    return KbList(
        total=total or 0,
        items=[KbItem.model_validate(r, from_attributes=True) for r in rows],
    )


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_kb(
    body: KbCreate,
    principal: Member,
    db: TenantDb,
    queue: Annotated[Queue, Depends(get_queue)],
    background: BackgroundTasks,
) -> KbItem:
    text = body.text.strip()
    if not text:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "kb_text_empty")
    chunk = KbChunk(
        tenant_id=principal.tenant_id,
        source=MANUAL_SOURCE,
        title=_clean_title(body.title),
        text=text,
        embedding_stale=True,
    )
    db.add(chunk)
    await db.flush()
    _enqueue_reindex(background, queue, principal.tenant_id)
    row = (await db.execute(select(*COLUMNS).where(KbChunk.id == chunk.id))).one()
    return KbItem.model_validate(row, from_attributes=True)


@router.patch("/{chunk_id}")
async def update_kb(
    chunk_id: uuid.UUID,
    body: KbPatch,
    principal: Member,
    db: TenantDb,
    queue: Annotated[Queue, Depends(get_queue)],
    background: BackgroundTasks,
) -> KbItem:
    if not body.model_fields_set:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "nothing_to_update")
    cleaned_text: str | None = None
    if "text" in body.model_fields_set:
        cleaned_text = body.text.strip() if body.text is not None else ""
        if not cleaned_text:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "kb_text_empty")

    chunk = await db.get(KbChunk, chunk_id, with_for_update=True)
    if chunk is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "kb_not_found")

    new_title = _clean_title(body.title) if "title" in body.model_fields_set else chunk.title
    new_text = cleaned_text if cleaned_text is not None else chunk.text

    if kb_text(new_title, new_text) != kb_text(chunk.title, chunk.text):
        await db.execute(
            update(KbChunk)
            .where(KbChunk.id == chunk_id)
            .values(
                title=new_title,
                text=new_text,
                embedding_stale=True,
                updated_at=func.now(),
            )
        )
        _enqueue_reindex(background, queue, principal.tenant_id)

    row = (await db.execute(select(*COLUMNS).where(KbChunk.id == chunk_id))).one()
    return KbItem.model_validate(row, from_attributes=True)


@router.delete("/{chunk_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_kb(chunk_id: uuid.UUID, principal: Member, db: TenantDb) -> None:
    deleted = await db.scalar(delete(KbChunk).where(KbChunk.id == chunk_id).returning(KbChunk.id))
    if deleted is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "kb_not_found")
