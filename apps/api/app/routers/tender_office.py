import io
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import PurePath
from typing import Annotated, Any, Literal
from urllib.parse import quote

import structlog
from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from openpyxl import Workbook
from pydantic import BaseModel
from sqlalchemy import case, func, select

from app.auth.deps import TenantDb
from app.core.storage import Storage, get_storage
from app.models import Tender, TenderDocument, TenderProfile
from app.routers.leads import csv_cell
from app.routers.tenders import Member, Owner, TenderRow, load_tender, row_out
from app.tenders.calc import calc_from_json, compute
from app.tenders.documents import (
    DOCUMENTS_PER_TENANT,
    FILE_TYPES,
    LOCAL_TZ,
    MAX_BYTES,
    document_out,
    local_day,
)
from app.tenders.offer import Kind, build, render_docx, render_pdf
from app.tenders.schemas import (
    LossReason,
    TenderDocumentOut,
    TenderDocumentPatch,
    TenderProfileIn,
    TenderProfileOut,
    TenderSummary,
)

log = structlog.get_logger()

router = APIRouter(prefix="/tenders", tags=["tenders"])

CHUNK = 1024 * 1024
BOARD_STAGES = ("new", "watching", "preparing", "submitted", "won", "lost")
BOARD_ITEMS = 30
EXPORT_LIMIT = 5000
REASONS = 10
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class TenderBoardColumn(BaseModel):
    stage: str
    total: int
    items: list[TenderRow]


def attachment(name: str) -> str:
    name = "".join(char for char in name if char.isprintable())
    ascii_name = name.encode("ascii", "ignore").decode() or "file"
    ascii_name = ascii_name.replace('"', "").replace("\\", "")
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}"


def profile_out(profile: TenderProfile) -> TenderProfileOut:
    return TenderProfileOut.model_validate(profile, from_attributes=True)


@router.get("/profile")
async def get_profile(principal: Member, db: TenantDb) -> TenderProfileOut | None:
    profile = await db.scalar(select(TenderProfile))
    return profile_out(profile) if profile else None


@router.put("/profile")
async def save_profile(body: TenderProfileIn, principal: Owner, db: TenantDb) -> TenderProfileOut:
    profile = await db.scalar(select(TenderProfile))
    if profile is None:
        profile = TenderProfile(tenant_id=principal.tenant_id, **body.model_dump())
        db.add(profile)
    else:
        for key, value in body.model_dump().items():
            setattr(profile, key, value)
    await db.flush()
    await db.refresh(profile)
    return profile_out(profile)


async def load_document(db: TenantDb, document_id: uuid.UUID) -> TenderDocument:
    document = await db.get(TenderDocument, document_id)
    if document is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "tender_document_not_found")
    return document


async def read_limited(file: UploadFile) -> bytes:
    data = bytearray()
    while chunk := await file.read(CHUNK):
        data.extend(chunk)
        if len(data) > MAX_BYTES:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "file_too_large")
    return bytes(data)


async def deadline_of(db: TenantDb, document: TenderDocument) -> datetime | None:
    if document.tender_id is None:
        return None
    deadline: datetime | None = await db.scalar(
        select(Tender.deadline_at).where(Tender.id == document.tender_id)
    )
    return deadline


@router.get("/documents")
async def list_documents(principal: Member, db: TenantDb) -> list[TenderDocumentOut]:
    rows = await db.scalars(
        select(TenderDocument)
        .where(TenderDocument.tender_id.is_(None))
        .order_by(TenderDocument.valid_until.asc().nulls_last(), TenderDocument.title)
    )
    now = datetime.now(UTC)
    return [document_out(row, None, now) for row in rows]


@router.post("/documents", status_code=status.HTTP_201_CREATED)
async def upload_document(
    principal: Member,
    db: TenantDb,
    storage: Annotated[Storage, Depends(get_storage)],
    file: Annotated[UploadFile, File()],
    title: Annotated[str | None, Form(max_length=300)] = None,
    valid_until: Annotated[date | None, Form()] = None,
    tender_id: Annotated[uuid.UUID | None, Form()] = None,
) -> TenderDocumentOut:
    file_name = PurePath(file.filename or "document").name[:255] or "document"
    content_type = FILE_TYPES.get(PurePath(file_name).suffix.lower())
    if content_type is None:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "tender_document_type")
    deadline = None
    if tender_id is not None:
        deadline = (await load_tender(db, tender_id)).deadline_at
    total = await db.scalar(select(func.count()).select_from(TenderDocument))
    if int(total or 0) >= DOCUMENTS_PER_TENANT:
        raise HTTPException(status.HTTP_409_CONFLICT, "tender_document_limit")
    data = await read_limited(file)
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "empty_file")
    document_id = uuid.uuid4()
    suffix = PurePath(file_name).suffix.lower()
    key = f"tenants/{principal.tenant_id}/tenders/{document_id}{suffix}"
    await storage.put(key, data, content_type)
    clean_title = (
        " ".join((title or "").split())[:300] or PurePath(file_name).stem[:300] or "Документ"
    )
    document = TenderDocument(
        id=document_id,
        tenant_id=principal.tenant_id,
        tender_id=tender_id,
        title=clean_title,
        file_name=file_name,
        file_key=key,
        content_type=content_type,
        size_bytes=len(data),
        valid_until=valid_until,
    )
    db.add(document)
    await db.flush()
    await db.refresh(document)
    return document_out(document, deadline, datetime.now(UTC))


@router.patch("/documents/{document_id}")
async def update_document(
    document_id: uuid.UUID, body: TenderDocumentPatch, principal: Member, db: TenantDb
) -> TenderDocumentOut:
    document = await load_document(db, document_id)
    changes = body.model_dump(exclude_unset=True)
    if "title" in changes:
        if not changes["title"]:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "title_required")
        document.title = changes["title"]
    if "valid_until" in changes:
        document.valid_until = changes["valid_until"]
    if changes.get("library"):
        document.tender_id = None
    await db.flush()
    await db.refresh(document)
    return document_out(document, await deadline_of(db, document), datetime.now(UTC))


@router.delete("/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    document_id: uuid.UUID,
    principal: Member,
    db: TenantDb,
    storage: Annotated[Storage, Depends(get_storage)],
) -> Response:
    document = await load_document(db, document_id)
    key = document.file_key
    await db.delete(document)
    await db.flush()
    try:
        await storage.delete(key)
    except Exception as exc:
        log.warning("tenders.document_delete_failed", error=type(exc).__name__)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/documents/{document_id}/file", response_class=Response)
async def download_document(
    document_id: uuid.UUID,
    principal: Member,
    db: TenantDb,
    storage: Annotated[Storage, Depends(get_storage)],
) -> Response:
    document = await load_document(db, document_id)
    data = await storage.get(document.file_key)
    return Response(
        data,
        media_type=document.content_type,
        headers={
            "Content-Disposition": attachment(document.file_name),
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/summary")
async def summary(
    principal: Member,
    db: TenantDb,
    days: Annotated[int | None, Query(ge=1, le=3660)] = None,
) -> TenderSummary:
    decided: list[Any] = [Tender.stage.in_(("won", "lost"))]
    if days:
        decided.append(Tender.decided_at >= datetime.now(UTC) - timedelta(days=days))
    won_amount = func.coalesce(Tender.result_amount_kzt, Tender.our_price_kzt, 0)
    row = (
        await db.execute(
            select(
                func.count(case((Tender.stage == "won", 1))),
                func.count(case((Tender.stage == "lost", 1))),
                func.coalesce(func.sum(case((Tender.stage == "won", won_amount))), 0),
            ).where(*decided)
        )
    ).one()
    open_counts = (
        await db.execute(
            select(
                func.count(case((Tender.stage == "submitted", 1))),
                func.count(case((Tender.stage == "preparing", 1))),
            )
        )
    ).one()
    reason = func.coalesce(Tender.loss_reason, "")
    reasons = await db.execute(
        select(reason, func.count())
        .where(*decided, Tender.stage == "lost")
        .group_by(reason)
        .order_by(func.count().desc(), reason)
        .limit(REASONS)
    )
    won, lost = int(row[0]), int(row[1])
    rate = None
    if won + lost:
        rate = (Decimal(won * 100) / (won + lost)).quantize(Decimal("0.1"), ROUND_HALF_UP)
    return TenderSummary(
        days=days,
        decided=won + lost,
        won=won,
        lost=lost,
        win_rate=rate,
        won_amount_kzt=int(row[2]),
        submitted=int(open_counts[0]),
        preparing=int(open_counts[1]),
        reasons=[
            LossReason(reason=text or "Причина не указана", count=int(number))
            for text, number in reasons
        ],
    )


@router.get("/board")
async def board(principal: Member, db: TenantDb) -> list[TenderBoardColumn]:
    columns = []
    for stage in BOARD_STAGES:
        order = (
            (Tender.decided_at.desc().nulls_last(), Tender.updated_at.desc())
            if stage in ("won", "lost")
            else (Tender.deadline_at.asc().nulls_last(), Tender.created_at.desc())
        )
        rows = await db.scalars(
            select(Tender).where(Tender.stage == stage).order_by(*order).limit(BOARD_ITEMS)
        )
        total = await db.scalar(
            select(func.count()).select_from(Tender).where(Tender.stage == stage)
        )
        columns.append(
            TenderBoardColumn(
                stage=stage, total=int(total or 0), items=[row_out(row) for row in rows]
            )
        )
    return columns


STAGE_NAMES = {
    "new": "Новые",
    "watching": "Слежу",
    "preparing": "Готовлю заявку",
    "submitted": "Заявка подана",
    "won": "Выиграли",
    "lost": "Не выиграли",
    "skipped": "Не участвуем",
}
EXPORT_COLUMNS = (
    "Площадка",
    "Объявление",
    "Лот",
    "Название",
    "Заказчик",
    "БИН заказчика",
    "Сумма лота, ₸",
    "Себестоимость, ₸",
    "Наша цена, ₸",
    "Этап",
    "Конец приёма заявок",
    "Итоговая сумма, ₸",
    "Причина проигрыша",
    "Ссылка",
)


def local_time(moment: datetime | None) -> datetime | None:
    if moment is None:
        return None
    return moment.astimezone(LOCAL_TZ).replace(tzinfo=None)


def cell(value: Any) -> Any:
    return csv_cell(value) if isinstance(value, str) else value


@router.get("/export", response_class=Response)
async def export(
    principal: Member,
    db: TenantDb,
    stage: Literal["new", "watching", "preparing", "submitted", "won", "lost", "skipped"]
    | None = None,
) -> Response:
    query = select(Tender).order_by(Tender.created_at.desc()).limit(EXPORT_LIMIT)
    if stage:
        query = query.where(Tender.stage == stage)
    rows = await db.scalars(query)
    book = Workbook(write_only=True)
    sheet = book.create_sheet("Закупки")
    sheet.append(list(EXPORT_COLUMNS))
    for tender in rows:
        sheet.append(
            [
                cell(tender.portal),
                cell(tender.announce_number),
                cell(tender.lot_number),
                cell(tender.title),
                cell(tender.customer_name),
                cell(tender.customer_bin),
                tender.amount_kzt,
                tender.cost_kzt,
                tender.our_price_kzt,
                STAGE_NAMES.get(tender.stage, tender.stage),
                local_time(tender.deadline_at),
                tender.result_amount_kzt,
                cell(tender.loss_reason),
                cell(tender.url),
            ]
        )
    buffer = io.BytesIO()
    book.save(buffer)
    stamp = local_day(datetime.now(UTC)).isoformat()
    return Response(
        buffer.getvalue(),
        media_type=XLSX,
        headers={"Content-Disposition": attachment(f"tenders-{stamp}.xlsx")},
    )


@router.get("/{tender_id}/paper", response_class=Response)
async def paper(
    tender_id: uuid.UUID,
    principal: Member,
    db: TenantDb,
    kind: Kind = "offer",
    format_: Annotated[Literal["pdf", "docx"], Query(alias="format")] = "pdf",
) -> Response:
    tender = await load_tender(db, tender_id)
    profile = await db.scalar(select(TenderProfile))
    if profile is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "tender_profile_missing")
    if not tender.calc:
        raise HTTPException(status.HTTP_409_CONFLICT, "tender_calc_missing")
    calc = calc_from_json(tender.calc)
    block = build(
        kind,
        tender=tender,
        profile=profile,
        calc=calc,
        result=compute(calc, tender.amount_kzt),
        issued=local_day(datetime.now(UTC)),
    )
    name = "kp" if kind == "offer" else "spec"
    number = tender.announce_number or tender.lot_number or str(tender.id)[:8]
    if format_ == "docx":
        return Response(
            render_docx(block),
            media_type=DOCX,
            headers={"Content-Disposition": attachment(f"{name}-{number}.docx")},
        )
    return Response(
        render_pdf(block),
        media_type="application/pdf",
        headers={"Content-Disposition": attachment(f"{name}-{number}.pdf")},
    )
