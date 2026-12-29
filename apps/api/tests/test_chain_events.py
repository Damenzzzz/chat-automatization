import asyncio
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.tools import ToolBox
from app.catalog.ingest import run_ingest
from app.chains import events as chain_events
from app.chains.events import emit, note_unanswered, set_kicker
from app.core.storage import MemoryStorage
from app.db.session import tenant_session
from app.llm import ToolCall
from app.models import Lead, Unanswered
from app.seed import DEMO_TENANT_ID
from tests.agent_helpers import make_agent, make_conversation
from tests.chain_helpers import event_kinds, shop_events
from tests.conftest import RecordingQueue
from tests.fake_ml import FakeML, make_shop
from tests.files import XLSX, xlsx_bytes
from tests.tender_helpers import make_tender

HEADER = ["Артикул", "Наименование", "Цена, тг", "Остаток"]
MAPPING = {"Артикул": "sku", "Наименование": "name", "Цена, тг": "price", "Остаток": "stock"}


async def make_lead(
    engine: AsyncEngine, tenant_id: uuid.UUID, status: str = "new", sandbox: bool = False
) -> uuid.UUID:
    _, conversation_id = await make_conversation(engine, tenant_id)
    async with engine.begin() as conn:
        if sandbox:
            await conn.execute(
                text("UPDATE conversations SET sandbox = true WHERE id = :c"),
                {"c": conversation_id},
            )
        lead_id: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO leads (tenant_id, conversation_id, total_kzt, status)"
                " VALUES (:t, :c, 9000, :s) RETURNING id"
            ),
            {"t": tenant_id, "c": conversation_id, "s": status},
        )
    return lead_id


def test_event_data_keeps_only_short_scalars() -> None:
    assert chain_events.clean_data({"count": 3, "status": "done", "x": None}) == {
        "count": 3,
        "status": "done",
        "x": None,
    }
    with pytest.raises(ValueError, match="too long"):
        chain_events.clean_data({"text": "покупатель написал длинное сообщение " * 3})
    with pytest.raises(TypeError):
        chain_events.clean_data({"items": [1, 2]})  # type: ignore[dict-item]


async def test_emit_writes_in_same_transaction_and_kicks_after_commit(
    owner_engine: AsyncEngine,
) -> None:
    tenant_id, conversation_id = await make_conversation(owner_engine)
    kicked: list[uuid.UUID] = []

    async def kick(tenant: uuid.UUID) -> None:
        kicked.append(tenant)

    previous = set_kicker(kick)
    try:
        with pytest.raises(RuntimeError):
            async with tenant_session(tenant_id) as session:
                lead = Lead(tenant_id=tenant_id, conversation_id=conversation_id, total_kzt=1)
                session.add(lead)
                emit(session, "lead.created", lead)
                raise RuntimeError
        await asyncio.sleep(0)
        assert kicked == [] and await event_kinds(owner_engine, tenant_id) == []

        async with tenant_session(tenant_id) as session:
            lead = Lead(tenant_id=tenant_id, conversation_id=conversation_id, total_kzt=1)
            session.add(lead)
            emit(session, "lead.created", lead)
            demo = chain_events.Ref(DEMO_TENANT_ID, "lead", lead.id)
            assert emit(session, "lead.done", demo) is None
            assert lead.id is not None
        await asyncio.sleep(0)
    finally:
        set_kicker(previous)
    assert kicked == [tenant_id]
    rows = await shop_events(owner_engine, tenant_id)
    assert [(r.kind, r.subject_type, r.subject_id) for r in rows] == [
        ("lead.created", "lead", lead.id)
    ]


async def test_demo_shop_writes_no_events(owner_engine: AsyncEngine) -> None:
    async with tenant_session(DEMO_TENANT_ID) as session:
        ref = chain_events.Ref(DEMO_TENANT_ID, "lead", uuid.uuid4())
        assert emit(session, "lead.done", ref) is None


async def test_bot_lead_creates_event_but_sandbox_does_not(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(owner_engine, [{"name": "Розы", "price": 9000}])
    for sandbox in (True, False):
        _, conversation_id = await make_conversation(owner_engine, tenant_id)
        box = ToolBox(tenant_id, conversation_id, FakeML(), RecordingQueue(), sandbox=sandbox)
        call = ToolCall(
            "create_lead", {"items": [{"sku": "Розы"}], "contact_phone": "+77011234567"}
        )
        assert "lead_number" in (await box.run(call)).result
    rows = await shop_events(owner_engine, tenant_id)
    assert [(r.kind, r.subject_type) for r in rows] == [("lead.created", "lead")]


async def test_lead_status_events_from_card_and_bulk(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    first, second, third = [await make_lead(owner_engine, owner) for _ in range(3)]
    await client.patch(f"/leads/{first}", json={"status": "in_progress"})
    done = await client.patch(f"/leads/{first}", json={"status": "done"})
    assert done.status_code == 200, done.text
    await client.patch(f"/leads/{first}", json={"status": "done", "note": "ещё раз"})
    bulk = await client.post(
        "/leads/bulk", json={"ids": [str(second), str(third), str(first)], "status": "cancelled"}
    )
    assert bulk.status_code == 200, bulk.text
    rows = await shop_events(owner_engine, owner)
    assert sorted((r.kind, str(r.subject_id)) for r in rows) == sorted(
        [
            ("lead.done", str(first)),
            ("lead.cancelled", str(first)),
            ("lead.cancelled", str(second)),
            ("lead.cancelled", str(third)),
        ]
    )
    assert all(r.data == {"total_kzt": 9000} for r in rows)


async def test_visit_events_from_schedule(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await client.put("/booking/settings", json={"enabled": True})
    week = [{"weekday": d, "start": "09:00", "end": "21:00"} for d in range(7)]
    staff = (await client.post("/booking/staff", json={"name": "Айгуль", "hours": week})).json()

    async def book(start: str) -> str:
        created = await client.post(
            "/booking/appointments",
            json={"staff_id": staff["id"], "day": "2030-01-10", "start": start},
        )
        assert created.status_code == 201, created.text
        return str(created.json()["id"])

    moved, cancelled, done, no_show = [await book(t) for t in ("10:00", "12:00", "14:00", "16:00")]
    patches: list[tuple[str, dict[str, Any]]] = [
        (moved, {"start": "11:00"}),
        (moved, {"note": "без изменений времени", "start": "11:00"}),
        (cancelled, {"status": "cancelled"}),
        (done, {"status": "done"}),
        (no_show, {"status": "no_show"}),
        (no_show, {"status": "no_show"}),
    ]
    for appointment_id, body in patches:
        answer = await client.patch(f"/booking/appointments/{appointment_id}", json=body)
        assert answer.status_code == 200, answer.text
    rows = await shop_events(owner_engine, owner)
    assert sorted((r.kind, str(r.subject_id)) for r in rows) == sorted(
        [
            ("visit.moved", moved),
            ("visit.cancelled", cancelled),
            ("visit.done", done),
            ("visit.no_show", no_show),
        ]
    )
    moved_from = next(r.data for r in rows if r.kind == "visit.moved")
    assert moved_from == {"starts_at": "2030-01-10T05:00:00+00:00", "staff_id": staff["id"]}


async def test_product_events_from_form(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    created = await client.post("/products", json={"name": "Розы", "price": 900, "stock": 0})
    product_id = created.json()["id"]
    for stock in (0, 3, 5):
        await client.patch(f"/products/{product_id}", json={"stock": stock})
    await client.patch(f"/products/{product_id}", json={"stock": None})
    await client.patch(f"/products/{product_id}", json={"stock": 2})
    rows = await shop_events(owner_engine, owner)
    assert [(r.kind, str(r.subject_id), r.data) for r in rows] == [
        ("product.created", product_id, {}),
        ("product.back_in_stock", product_id, {"stock": 3}),
    ]


async def test_product_events_from_import(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    queue: RecordingQueue,
    storage: MemoryStorage,
) -> None:
    async def load(rows: list[list[Any]]) -> str:
        upload = await client.post(
            "/catalog/uploads", files={"file": ("price.xlsx", xlsx_bytes([HEADER, *rows]), XLSX)}
        )
        job_id = upload.json()["id"]
        confirm = await client.post(f"/catalog/uploads/{job_id}/confirm", json={"mapping": MAPPING})
        assert confirm.status_code == 202, confirm.text
        await run_ingest(owner, uuid.UUID(job_id), storage)
        return str(job_id)

    first = await load([["A-1", "Розы", 900, 0], ["A-2", "Тюльпаны", 500, 4]])
    await load([["A-1", "Розы", 900, 7], ["A-2", "Тюльпаны", 500, 0]])
    rows = await shop_events(owner_engine, owner)
    assert sorted((r.kind, r.data.get("job_id")) for r in rows) == [
        ("product.back_in_stock", None),
        ("product.created", first),
        ("product.created", first),
    ]
    assert next(r.data for r in rows if r.kind == "product.back_in_stock") == {"stock": 7}


async def test_tender_won_event(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    tender_id = await make_tender(owner_engine, owner, stage="submitted")
    for stage in ("won", "won"):
        answer = await client.patch(f"/tenders/{tender_id}", json={"stage": stage})
        assert answer.status_code == 200, answer.text
    assert await event_kinds(owner_engine, owner) == ["tender.won"]


async def test_question_repeated_on_third_unanswered(owner_engine: AsyncEngine) -> None:
    tenant_id, _ = await make_conversation(owner_engine)
    asked = ["Есть доставка в Талгар?", " есть  доставка в талгар? ", "Где вы находитесь?"]
    asked += ["ЕСТЬ ДОСТАВКА В ТАЛГАР?", "Есть доставка в Талгар?"]
    for question in asked:
        _, conversation_id = await make_conversation(owner_engine, tenant_id)
        async with tenant_session(tenant_id) as session:
            row = Unanswered(
                tenant_id=tenant_id, conversation_id=conversation_id, question=question
            )
            session.add(row)
            await note_unanswered(session, row)
    rows = await shop_events(owner_engine, tenant_id)
    assert [(r.kind, r.subject_type, r.data) for r in rows] == [
        ("question.repeated", "unanswered", {"count": 3})
    ]


async def test_bot_meter_reports_repeated_question_outside_sandbox(
    owner_engine: AsyncEngine,
) -> None:
    agent, _ = await make_agent()
    tenant_id, sandbox_id = await make_conversation(owner_engine)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE conversations SET sandbox = true WHERE id = :c"), {"c": sandbox_id}
        )
    question = "Можно оплатить криптовалютой?"
    for _ in range(3):
        await agent.run(tenant_id=tenant_id, conversation_id=sandbox_id, text=question)
    assert await event_kinds(owner_engine, tenant_id) == []
    for _ in range(3):
        _, conversation_id = await make_conversation(owner_engine, tenant_id)
        await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text=question)
    assert await event_kinds(owner_engine, tenant_id) == ["question.repeated"]
