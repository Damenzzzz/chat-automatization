import uuid
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Tender, TenderDocument
from app.tenders.schemas import DocumentWarning, TenderDocumentOut

LOCAL_TZ = ZoneInfo("Asia/Almaty")
SOON = timedelta(days=30)
MAX_BYTES = 20 * 1024 * 1024
DOCUMENTS_PER_TENANT = 1000
FILE_TYPES = {
    ".pdf": "application/pdf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".zip": "application/zip",
}


def local_day(moment: datetime) -> date:
    return moment.astimezone(LOCAL_TZ).date()


def warning(
    valid_until: date | None, deadline: datetime | None, now: datetime
) -> DocumentWarning | None:
    """Документ действует по valid_until включительно; нужен он до вскрытия — до срока приёма."""
    if valid_until is None:
        return None
    today = local_day(now)
    if valid_until < today:
        return "expired"
    if deadline is not None and valid_until < local_day(deadline):
        return "before_deadline"
    if valid_until <= today + SOON:
        return "soon"
    return None


def document_out(
    document: TenderDocument, deadline: datetime | None, now: datetime
) -> TenderDocumentOut:
    return TenderDocumentOut(
        id=document.id,
        tender_id=document.tender_id,
        title=document.title,
        file_name=document.file_name,
        content_type=document.content_type,
        size_bytes=document.size_bytes,
        valid_until=document.valid_until,
        warning=warning(document.valid_until, deadline, now),
        created_at=document.created_at,
    )


def checklist_ids(checklist: list[Any]) -> set[uuid.UUID]:
    found = set()
    for item in checklist or []:
        raw = item.get("document_id") if isinstance(item, dict) else None
        if raw:
            try:
                found.add(uuid.UUID(str(raw)))
            except ValueError:
                continue
    return found


async def tender_documents(
    db: AsyncSession, tender: Tender, now: datetime
) -> list[TenderDocumentOut]:
    linked = checklist_ids(tender.checklist)
    condition = TenderDocument.tender_id == tender.id
    if linked:
        condition = or_(condition, TenderDocument.id.in_(linked))
    rows = await db.scalars(
        select(TenderDocument).where(condition).order_by(TenderDocument.created_at)
    )
    return [document_out(row, tender.deadline_at, now) for row in rows]


async def known_documents(
    db: AsyncSession, tender_id: uuid.UUID, ids: set[uuid.UUID]
) -> set[uuid.UUID]:
    if not ids:
        return set()
    rows = await db.scalars(
        select(TenderDocument.id).where(
            TenderDocument.id.in_(ids),
            or_(TenderDocument.tender_id.is_(None), TenderDocument.tender_id == tender_id),
        )
    )
    return set(rows)
