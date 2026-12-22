import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.tenders.source import PortalLot, SourceQuery

NOW = datetime(2026, 12, 22, 6, 0, tzinfo=UTC)


def portal_lot(external_id: str, **extra: Any) -> PortalLot:
    base = PortalLot(
        external_id=external_id,
        title=f"Бумага офисная А4 ({external_id})",
        description="Бумага для принтера",
        customer_name="Акимат",
        amount_kzt=500_000,
        kato=("751110000",),
        deadline_at=NOW + timedelta(days=5),
        url=f"https://goszakup.gov.kz/ru/announce/index/{external_id}",
    )
    return replace(base, **extra)


class FakeSource:
    name = "goszakup"

    def __init__(self, lots: dict[str, list[PortalLot]] | None = None) -> None:
        self.lots = lots or {}
        self.queries: list[str] = []
        self.error: Exception | None = None

    async def search(self, query: SourceQuery) -> list[PortalLot]:
        self.queries.append(query.keyword)
        if self.error:
            raise self.error
        return list(self.lots.get(query.keyword, []))


async def make_search(
    engine: AsyncEngine, tenant_id: uuid.UUID, keywords: list[str], **extra: Any
) -> uuid.UUID:
    values = {
        "name": "Бумага",
        "minus_words": [],
        "regions": [],
        "amount_min": None,
        "amount_max": None,
        **extra,
    }
    async with engine.begin() as conn:
        search_id: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO tender_searches (tenant_id, name, keywords, minus_words, regions,"
                " amount_min, amount_max) VALUES (:t, :name, :k, :minus_words, :regions,"
                " :amount_min, :amount_max) RETURNING id"
            ),
            {"t": tenant_id, "k": keywords, **values},
        )
    return search_id


async def make_tender(
    engine: AsyncEngine, tenant_id: uuid.UUID, title: str = "Ручной лот", **extra: Any
) -> uuid.UUID:
    values = {"stage": "new", "deadline_at": None, "source": "manual", "portal": "other", **extra}
    async with engine.begin() as conn:
        tender_id: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO tenders (tenant_id, source, portal, external_id, title, stage,"
                " deadline_at) VALUES (:t, :source, :portal, :e, :title, :stage, :deadline_at)"
                " RETURNING id"
            ),
            {"t": tenant_id, "e": uuid.uuid4().hex, "title": title, **values},
        )
    return tender_id
