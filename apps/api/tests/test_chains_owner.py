import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.automations import base
from app.automations.base import Deps
from app.catalog.ingest import run_ingest
from app.chains.engine import process_tenant
from app.chains.events import emit, note_unanswered
from app.core.storage import MemoryStorage
from app.db.session import tenant_session
from app.models import Lead, Unanswered
from tests.agent_helpers import make_conversation
from tests.chain_helpers import FakeOutbound, chain_steps, enable_chain
from tests.files import XLSX, xlsx_bytes
from tests.tender_helpers import make_tender

ALMATY = ZoneInfo("Asia/Almaty")
LATER = timedelta(minutes=16)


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
def deps(redis: Redis) -> Deps:
    return Deps(redis, {}, FakeOutbound())  # type: ignore[arg-type]


async def new_lead(engine: AsyncEngine, tenant_id: uuid.UUID | None = None) -> tuple[Any, ...]:
    tenant_id, conversation_id = await make_conversation(engine, tenant_id)
    async with tenant_session(tenant_id) as session:
        lead = Lead(tenant_id=tenant_id, conversation_id=conversation_id, total_kzt=12000)
        session.add(lead)
        emit(session, "lead.created", lead)
    return tenant_id, lead.id


async def test_slow_lead_reminds_team_once(
    owner_engine: AsyncEngine, deps: Deps, redis: Redis, told: list[Any]
) -> None:
    tenant_id, lead_id = await new_lead(owner_engine)
    _, taken_id = await new_lead(owner_engine, tenant_id)
    now = datetime.now(UTC)
    await process_tenant(tenant_id, deps, now)
    steps = await chain_steps(owner_engine, tenant_id)
    assert [(s.step, s.status) for s in steps] == [("remind", "scheduled")] * 2
    assert all(timedelta(minutes=14) < s.due_at - now < timedelta(minutes=16) for s in steps)

    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE leads SET status = 'in_progress' WHERE id = :l"), {"l": taken_id}
        )
    await process_tenant(tenant_id, deps, now + LATER)
    result = {s.link_id: (s.status, s.reason) for s in await chain_steps(owner_engine, tenant_id)}
    assert result[lead_id][0] == "done"
    assert result[taken_id] == ("skipped", "заявку уже взяли")
    assert len(told) == 1 and "ждёт уже" in told[0][0] and "12" in told[0][0]
    assert told[0][1] == ("owner", "manager")
    assert await redis.get(f"lead-reminded:{lead_id}") == "1"


async def test_slow_lead_without_telegram_leaves_room_for_lead_reminders(
    owner_engine: AsyncEngine, deps: Deps, redis: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def nobody(*args: Any, **kwargs: Any) -> int:
        return 0

    monkeypatch.setattr(base, "send_owner_message", nobody)
    tenant_id, lead_id = await new_lead(owner_engine)
    await process_tenant(tenant_id, deps, datetime.now(UTC) + LATER)
    [step] = await chain_steps(owner_engine, tenant_id)
    assert (step.status, step.reason) == ("skipped", "Telegram не привязан")
    assert await redis.get(f"lead-reminded:{lead_id}") is None


async def test_tender_won_creates_task_with_delivery_terms(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, deps: Deps, told: list[Any]
) -> None:
    analysis = {"delivery": [{"text": "в течение 20 рабочих дней", "quote": "", "found": False}]}
    plain = await make_tender(owner_engine, owner, "Бумага офисная А4", stage="submitted")
    with_terms = await make_tender(owner_engine, owner, "Картриджи", stage="submitted")
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE tenders SET analysis = cast(:a AS jsonb), our_price_kzt = 500000"
                " WHERE id = :i"
            ),
            {"a": json.dumps(analysis), "i": with_terms},
        )
    for tender_id in (plain, with_terms):
        await client.patch(f"/tenders/{tender_id}", json={"stage": "won"})
    await process_tenant(owner, deps)
    steps = {s.link_id: s for s in await chain_steps(owner_engine, owner, "tender_won")}
    assert {s.status for s in steps.values()} == {"needs_owner"}
    assert "Бумага офисная А4" in steps[plain].summary
    assert "сверьте с договором" in steps[plain].summary
    assert "20 рабочих дней" in steps[with_terms].summary
    assert "500 000" in steps[with_terms].summary.replace("\xa0", " ")
    assert len(told) == 2 and f"/tenders?id={plain}" in "".join(t[0] for t in told)
    tasks = (await client.get("/chains/steps", params={"chain": "tender_won"})).json()
    assert tasks["items"][0]["link"]["href"].startswith("/tenders?id=")


async def test_question_repeat_task_until_answered(
    owner_engine: AsyncEngine, deps: Deps, told: list[Any]
) -> None:
    tenant_id, _ = await make_conversation(owner_engine)
    for _ in range(3):
        _, conversation_id = await make_conversation(owner_engine, tenant_id)
        async with tenant_session(tenant_id) as session:
            row = Unanswered(
                tenant_id=tenant_id, conversation_id=conversation_id, question="Есть рассрочка?"
            )
            session.add(row)
            await note_unanswered(session, row)
    await process_tenant(tenant_id, deps)
    [step] = await chain_steps(owner_engine, tenant_id)
    assert step.status == "needs_owner" and step.link_type == "unanswered"
    assert "рассрочка" not in step.summary
    assert told == []


async def booking_setup(client: AsyncClient) -> str:
    await client.put("/booking/settings", json={"enabled": True})
    week = [{"weekday": d, "start": "00:00", "end": "23:59"} for d in range(7)]
    staff = (await client.post("/booking/staff", json={"name": "Айгуль", "hours": week})).json()
    return str(staff["id"])


async def book(client: AsyncClient, staff_id: str, start: datetime) -> str:
    local = start.astimezone(ALMATY)
    created = await client.post(
        "/booking/appointments",
        json={
            "staff_id": staff_id,
            "day": local.date().isoformat(),
            "start": f"{local:%H:%M}",
            "duration_min": 30,
        },
    )
    assert created.status_code == 201, created.text
    return str(created.json()["id"])


def soon(hours: int) -> datetime:
    moment = datetime.now(UTC) + timedelta(hours=hours)
    return moment.replace(minute=0, second=0, microsecond=0)


async def test_freed_slot_task_and_post_draft(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, deps: Deps
) -> None:
    staff_id = await booking_setup(client)
    near = await book(client, staff_id, soon(5))
    far = await book(client, staff_id, soon(72))
    moved = await book(client, staff_id, soon(8))
    for appointment_id in (near, far):
        await client.patch(f"/booking/appointments/{appointment_id}", json={"status": "cancelled"})
    target = soon(30).astimezone(ALMATY)
    await client.patch(
        f"/booking/appointments/{moved}",
        json={"start": f"{target:%H:%M}", "day": target.date().isoformat()},
    )
    await book(client, staff_id, soon(8))
    await process_tenant(owner, deps)
    steps = {s.status: s for s in await chain_steps(owner_engine, owner, "freed_slot")}
    assert set(steps) == {"needs_owner", "skipped"}
    task, skipped = steps["needs_owner"], steps["skipped"]
    local = soon(5).astimezone(ALMATY)
    assert task.link_type == "post"
    assert f"{local:%d.%m} в {local:%H:%M}" in task.summary and "Айгуль" in task.summary
    assert (skipped.link_id, skipped.reason) == (uuid.UUID(moved), "окно уже заняли")
    async with owner_engine.connect() as conn:
        post = (
            await conn.execute(
                text("SELECT status, body FROM posts WHERE id = :p"), {"p": task.link_id}
            )
        ).one()
    assert post.status == "draft" and "Успейте записаться" in post.body


async def test_new_product_post_and_one_task_for_big_import(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    storage: MemoryStorage,
) -> None:
    await enable_chain(owner_engine, owner, "new_product")
    await client.post("/products", json={"name": "Пион Сара Бернар", "price": 2500, "stock": 10})

    async def load(count: int, prefix: str) -> None:
        rows: list[list[Any]] = [["Артикул", "Наименование", "Цена, тг", "Остаток"]]
        rows += [[f"{prefix}-{i}", f"Роза {prefix} {i}", 900, 5] for i in range(count)]
        upload = await client.post(
            "/catalog/uploads", files={"file": ("p.xlsx", xlsx_bytes(rows), XLSX)}
        )
        job_id = upload.json()["id"]
        mapping = {
            "Артикул": "sku",
            "Наименование": "name",
            "Цена, тг": "price",
            "Остаток": "stock",
        }
        await client.post(f"/catalog/uploads/{job_id}/confirm", json={"mapping": mapping})
        await run_ingest(owner, uuid.UUID(job_id), storage)

    await load(7, "A")
    await load(2, "B")
    await process_tenant(owner, deps)
    steps = await chain_steps(owner_engine, owner, "new_product")
    batches = [s for s in steps if s.step == "batch"]
    posts = [s for s in steps if s.step == "post"]
    assert len(batches) == 1 and "Импорт добавил 7 новых товаров" in batches[0].summary
    assert batches[0].status == "needs_owner"
    assert len(posts) == 3 and {s.status for s in posts} == {"needs_owner"}
    async with owner_engine.connect() as conn:
        bodies = list(
            await conn.scalars(text("SELECT body FROM posts WHERE tenant_id = :t"), {"t": owner})
        )
    assert any("Пион Сара Бернар" in b and "2" in b for b in bodies) and len(bodies) == 3
