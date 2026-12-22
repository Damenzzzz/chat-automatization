import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import structlog
from sqlalchemy import func, literal_column, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Tender, TenderSearch
from app.tenders.source import PortalLot, SourceAccessError, SourceError, SourceQuery, TenderSource

log = structlog.get_logger()

PORTAL_FIELDS = (
    "lot_number",
    "announce_number",
    "title",
    "description",
    "customer_name",
    "customer_bin",
    "amount_kzt",
    "quantity",
    "kato",
    "method",
    "portal_status",
    "deadline_at",
    "published_at",
    "url",
    "files",
)


@dataclass(frozen=True)
class NewTender:
    id: uuid.UUID
    title: str
    amount_kzt: int | None
    deadline_at: datetime | None


@dataclass
class CrawlResult:
    searches: int = 0
    found: int = 0
    new: list[NewTender] = field(default_factory=list)
    errors: int = 0
    denied: bool = False


def normalize(text: str) -> str:
    return text.lower().replace("ё", "е")


def matches(lot: PortalLot, search: TenderSearch, now: datetime) -> bool:
    if lot.deadline_at is not None and lot.deadline_at <= now:
        return False
    if lot.amount_kzt is not None:
        if search.amount_min is not None and lot.amount_kzt < search.amount_min:
            return False
        if search.amount_max is not None and lot.amount_kzt > search.amount_max:
            return False
    if search.regions and not any(
        code.startswith(prefix) for code in lot.kato for prefix in search.regions
    ):
        return False
    text = normalize(f"{lot.title} {lot.description or ''}")
    return not any(normalize(word) in text for word in search.minus_words if word.strip())


async def upsert(
    session: AsyncSession, tenant_id: uuid.UUID, lot: PortalLot, search_id: uuid.UUID | None
) -> tuple[uuid.UUID, bool]:
    values = {name: getattr(lot, name) for name in PORTAL_FIELDS}
    values["kato"] = list(lot.kato)
    values["files"] = list(lot.files)
    stmt = insert(Tender).values(
        tenant_id=tenant_id,
        source="goszakup",
        portal="goszakup",
        external_id=lot.external_id,
        search_id=search_id,
        **values,
    )
    upserted: Any = stmt.on_conflict_do_update(
        index_elements=["tenant_id", "source", "external_id"],
        set_={
            **{name: stmt.excluded[name] for name in PORTAL_FIELDS},
            "search_id": func.coalesce(Tender.search_id, stmt.excluded.search_id),
        },
    ).returning(Tender.id, literal_column("(xmax = 0)").label("inserted"))
    row = (await session.execute(upserted)).one()
    return row.id, bool(row.inserted)


async def crawl(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    source: TenderSource,
    now: datetime,
    search_id: uuid.UUID | None = None,
) -> CrawlResult:
    query = select(TenderSearch).where(TenderSearch.is_active).order_by(TenderSearch.created_at)
    if search_id is not None:
        query = query.where(TenderSearch.id == search_id)
    result = CrawlResult()
    seen: set[str] = set()
    for search in await session.scalars(query):
        result.searches += 1
        lots: dict[str, PortalLot] = {}
        try:
            for keyword in search.keywords:
                for lot in await source.search(SourceQuery(keyword=keyword, now=now)):
                    lots.setdefault(lot.external_id, lot)
        except SourceAccessError:
            result.denied = True
            break
        except SourceError as exc:
            log.warning("tenders.source_failed", tenant_id=str(tenant_id), error=str(exc))
            result.errors += 1
            continue
        for lot in lots.values():
            if lot.external_id in seen or not matches(lot, search, now):
                continue
            seen.add(lot.external_id)
            tender_id, inserted = await upsert(session, tenant_id, lot, search.id)
            result.found += 1
            if inserted:
                result.new.append(NewTender(tender_id, lot.title, lot.amount_kzt, lot.deadline_at))
        search.last_checked_at = now
    await session.flush()
    return result
