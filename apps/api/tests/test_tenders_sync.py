import uuid
from datetime import timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.automations import base
from app.automations.base import Deps
from app.automations.runner import execute
from app.db.session import tenant_session
from app.models import TenderSearch
from app.tenders import service as tender_service
from app.tenders.source import SourceAccessError, SourceError
from app.tenders.sync import crawl, matches
from tests.conftest import create_user
from tests.tender_helpers import NOW, FakeSource, make_search, make_tender, portal_lot


def search(**extra: Any) -> TenderSearch:
    values = {
        "name": "Бумага",
        "keywords": ["бумага"],
        "minus_words": [],
        "regions": [],
        "amount_min": None,
        "amount_max": None,
        **extra,
    }
    return TenderSearch(**values)


def test_matching_rules() -> None:
    lot = portal_lot("1")
    assert matches(lot, search(), NOW)
    assert not matches(portal_lot("1", deadline_at=NOW - timedelta(minutes=1)), search(), NOW)
    assert not matches(lot, search(amount_min=600_000), NOW)
    assert not matches(lot, search(amount_max=400_000), NOW)
    assert matches(portal_lot("1", amount_kzt=None), search(amount_min=600_000), NOW)
    assert matches(lot, search(regions=["75"]), NOW)
    assert not matches(lot, search(regions=["71"]), NOW)
    assert not matches(portal_lot("1", kato=()), search(regions=["75"]), NOW)
    assert not matches(lot, search(minus_words=["ПРИНТЕР"]), NOW)
    assert matches(portal_lot("1", description="Ёлочная бумага"), search(), NOW)
    assert not matches(portal_lot("1", description="Ёлочная"), search(minus_words=["елоч"]), NOW)


async def _shop(engine: AsyncEngine) -> uuid.UUID:
    tenant_id, _, _ = await create_user(engine)
    return tenant_id


async def _rows(engine: AsyncEngine, tenant_id: uuid.UUID) -> list[Any]:
    async with engine.connect() as conn:
        result = await conn.execute(
            text(
                "SELECT external_id, title, stage, our_price_kzt, note, checklist, search_id"
                " FROM tenders WHERE tenant_id = :t ORDER BY external_id"
            ),
            {"t": tenant_id},
        )
        return list(result)


async def test_crawl_dedupes_and_keeps_manual_fields(owner_engine: AsyncEngine) -> None:
    tenant_id = await _shop(owner_engine)
    first = await make_search(owner_engine, tenant_id, ["бумага", "бумага а4"])
    await make_search(owner_engine, tenant_id, ["картон"], name="Картон")
    shared = portal_lot("1")
    source = FakeSource(
        {"бумага": [shared, portal_lot("2")], "бумага а4": [shared], "картон": [shared]}
    )

    async with tenant_session(tenant_id) as session:
        result = await crawl(session, tenant_id, source, NOW)
    assert (result.searches, result.found, len(result.new)) == (2, 2, 2)

    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE tenders SET stage = 'preparing', our_price_kzt = 450000, note = 'звонить',"
                ' checklist = \'[{"text": "Справка", "done": true}]\'::jsonb'
                " WHERE tenant_id = :t AND external_id = '1'"
            ),
            {"t": tenant_id},
        )
    source.lots["бумага"] = [portal_lot("1", title="Бумага А4, уточнено"), portal_lot("2")]
    async with tenant_session(tenant_id) as session:
        again = await crawl(session, tenant_id, source, NOW)

    assert again.new == []
    rows = await _rows(owner_engine, tenant_id)
    assert [row.external_id for row in rows] == ["1", "2"]
    kept = rows[0]
    assert kept.title == "Бумага А4, уточнено"
    assert (kept.stage, kept.our_price_kzt, kept.note) == ("preparing", 450000, "звонить")
    assert kept.checklist == [{"text": "Справка", "done": True}]
    assert kept.search_id == first


async def test_crawl_skips_failed_search_and_stops_on_denied(owner_engine: AsyncEngine) -> None:
    tenant_id = await _shop(owner_engine)
    await make_search(owner_engine, tenant_id, ["бумага"])
    source = FakeSource()
    source.error = SourceError("портал ответил 500")
    async with tenant_session(tenant_id) as session:
        failed = await crawl(session, tenant_id, source, NOW)
    assert (failed.errors, failed.denied) == (1, False)

    source.error = SourceAccessError()
    async with tenant_session(tenant_id) as session:
        denied = await crawl(session, tenant_id, source, NOW)
    assert denied.denied is True


async def test_shops_do_not_see_each_others_tenders(owner_engine: AsyncEngine) -> None:
    a, b = await _shop(owner_engine), await _shop(owner_engine)
    await make_search(owner_engine, a, ["бумага"])
    await make_search(owner_engine, b, ["бумага"])
    source = FakeSource({"бумага": [portal_lot("1")]})
    for tenant_id in (a, b):
        async with tenant_session(tenant_id) as session:
            assert len((await crawl(session, tenant_id, source, NOW)).new) == 1

    async with tenant_session(a) as session:
        seen = set((await session.scalars(text("SELECT tenant_id FROM tenders"))).all())
        searches = set((await session.scalars(text("SELECT tenant_id FROM tender_searches"))).all())
        updated = await session.execute(
            text("UPDATE tenders SET note = 'чужое' WHERE tenant_id = :b"), {"b": b}
        )
    assert seen == {a}
    assert searches == {a}
    assert updated.rowcount == 0  # type: ignore[attr-defined]


@pytest.fixture
def told(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, tuple[str, ...]]]:
    messages: list[tuple[str, tuple[str, ...]]] = []

    async def fake_send(
        tenant_id: uuid.UUID, body: str, adapters: Any, roles: tuple[str, ...] = ("owner",)
    ) -> int:
        messages.append((body, roles))
        return 1

    monkeypatch.setattr(base, "send_owner_message", fake_send)
    return messages


@pytest.fixture
def deps(redis: Redis, app: FastAPI) -> Deps:
    return Deps(redis, {}, None)  # type: ignore[arg-type]


async def _enable(engine: AsyncEngine, tenant_id: uuid.UUID) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO automations (tenant_id, kind, enabled) VALUES (:t, 'tenders', true)"),
            {"t": tenant_id},
        )


async def test_service_tells_about_new_lots_once(
    owner_engine: AsyncEngine,
    deps: Deps,
    told: list[tuple[str, tuple[str, ...]]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tenant_id = await _shop(owner_engine)
    await _enable(owner_engine, tenant_id)
    await make_search(owner_engine, tenant_id, ["бумага"])
    source = FakeSource({"бумага": [portal_lot("1"), portal_lot("2", title="Бумага\nА3")]})
    monkeypatch.setattr(tender_service, "get_source", lambda: source)

    run = await execute(tenant_id, "tenders", "schedule", deps, now=NOW)
    assert run is not None and run.status == "ok"
    assert run.details["new"] == 2
    assert len(told) == 1
    body, roles = told[0]
    assert body.startswith("Нашли 2 новых лота госзакупок:")
    assert "Бумага А3" in body
    assert "500 000 ₸" in body
    assert "/tenders?stage=new" in body
    assert roles == ("owner",)

    assert (
        await execute(tenant_id, "tenders", "schedule", deps, now=NOW + timedelta(hours=2)) is None
    )
    assert len(told) == 1


async def test_service_reminds_about_deadline_once(
    owner_engine: AsyncEngine,
    deps: Deps,
    told: list[tuple[str, tuple[str, ...]]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tenant_id = await _shop(owner_engine)
    await _enable(owner_engine, tenant_id)
    monkeypatch.setattr(tender_service, "get_source", lambda: None)
    await make_tender(
        owner_engine,
        tenant_id,
        "Готовим заявку",
        stage="preparing",
        deadline_at=NOW + timedelta(days=2),
    )
    await make_tender(
        owner_engine, tenant_id, "Далеко", stage="watching", deadline_at=NOW + timedelta(days=10)
    )
    await make_tender(
        owner_engine, tenant_id, "Не в работе", stage="new", deadline_at=NOW + timedelta(days=1)
    )

    run = await execute(tenant_id, "tenders", "schedule", deps, now=NOW)
    assert run is not None and run.details["reminded"] == 1
    assert len(told) == 1 and "Готовим заявку" in told[0][0]
    assert "Далеко" not in told[0][0] and "Не в работе" not in told[0][0]

    later = NOW + timedelta(hours=2)
    assert await execute(tenant_id, "tenders", "schedule", deps, now=later) is None
    assert len(told) == 1


async def test_service_without_token_is_quietly_empty(
    owner_engine: AsyncEngine,
    deps: Deps,
    told: list[tuple[str, tuple[str, ...]]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tenant_id = await _shop(owner_engine)
    await _enable(owner_engine, tenant_id)
    await make_search(owner_engine, tenant_id, ["бумага"])
    monkeypatch.setattr(tender_service, "get_source", lambda: None)

    assert await execute(tenant_id, "tenders", "schedule", deps, now=NOW) is None
    manual = await execute(tenant_id, "tenders", "manual", deps, now=NOW)
    assert manual is not None and manual.status == "empty"
    assert told == []


async def test_service_runs_hourly(owner_engine: AsyncEngine) -> None:
    service = tender_service.Tenders()
    settings = tender_service.TenderSettings()
    assert service.due(settings, {}, None, NOW)
    assert not service.due(settings, {}, NOW - timedelta(minutes=30), NOW)
    assert service.due(settings, {}, NOW - timedelta(hours=1), NOW)
