import asyncio
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.tools import NOTIFY, ToolBox
from app.agent.understand import Understanding
from app.channels.staff import staff_text
from app.llm import LLMResponse, ToolCall, Usage
from app.llm.fake import FakeLLM
from tests.agent_helpers import make_agent, make_conversation
from tests.booking_helpers import enable_booking, freeze, make_staff, product_id
from tests.chain_helpers import event_kinds, shop_events
from tests.conftest import RecordingQueue
from tests.fake_ml import FakeML, make_shop

CATALOG = [
    {"name": "Стрижка женская", "price": 8000, "stock": None},
    {"name": "Окрашивание", "price": 25000, "stock": None},
]
TOMORROW = "2026-12-23"


@pytest.fixture
async def salon(owner_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch) -> uuid.UUID:
    freeze(monkeypatch)
    tenant_id = await make_shop(owner_engine, CATALOG)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE products SET duration_min = 90 WHERE tenant_id = :t AND name = :n"),
            {"t": tenant_id, "n": "Окрашивание"},
        )
    return tenant_id


async def tools(
    engine: AsyncEngine, tenant_id: uuid.UUID, *, sandbox: bool = False
) -> tuple[ToolBox, RecordingQueue]:
    _, conversation_id = await make_conversation(engine, tenant_id)
    queue = RecordingQueue()
    return ToolBox(tenant_id, conversation_id, FakeML(), queue, sandbox=sandbox), queue


async def count(engine: AsyncEngine, table: str, tenant_id: uuid.UUID) -> int:
    async with engine.connect() as conn:
        value: int = await conn.scalar(
            text(f"SELECT count(*) FROM {table} WHERE tenant_id = :t"),  # noqa: S608
            {"t": tenant_id},
        )
    return value


async def test_tools_are_closed_until_booking_is_on(
    salon: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await make_staff(owner_engine, salon, "Айгуль")
    box, _ = await tools(owner_engine, salon)
    found = await box.run(ToolCall("find_slots", {"service": "Стрижка женская"}))
    assert "выключена" in found.result["error"]


async def test_find_slots_starts_after_lead_time(
    salon: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль")
    box, _ = await tools(owner_engine, salon)
    found = await box.find_slots("стрижка")
    assert found.result["price"] == 8000
    first = found.result["slots"][0]
    assert (first["date"], first["times"][0], first["staff"]) == ("2026-12-22", "10:00", "Айгуль")
    assert "примеры" in found.result["note"]
    assert len({s["date"] for s in found.result["slots"]}) == 3
    assert max(t for s in found.result["slots"] for t in s["times"]) >= "17:00"
    assert {c["type"] for c in found.context} == {"product", "slot"}

    evening = await box.find_slots("Окрашивание", date=TOMORROW, part_of_day="evening")
    assert [s["times"] for s in evening.result["slots"]] == [["17:00"]]
    assert evening.result["duration_min"] == 90


async def test_whole_day_is_offered(salon: uuid.UUID, owner_engine: AsyncEngine) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль")
    box, _ = await tools(owner_engine, salon)
    found = await box.find_slots("Стрижка женская", date=TOMORROW)
    [day] = found.result["slots"]
    assert len(day["times"]) > 6 and day["times"][-1] >= "17:00"
    assert "note" not in found.result


async def test_staff_limited_to_their_services(salon: uuid.UUID, owner_engine: AsyncEngine) -> None:
    await enable_booking(owner_engine, salon)
    colour = await product_id(owner_engine, salon, "Окрашивание")
    await make_staff(owner_engine, salon, "Айгуль", products=[colour])
    box, _ = await tools(owner_engine, salon)
    assert "error" in (await box.find_slots("Стрижка женская")).result
    assert (await box.find_slots("Окрашивание")).result["slots"]
    assert "нет" in (await box.find_slots("Окрашивание", staff="Динара")).result["error"]


async def test_book_creates_appointment_and_lead(
    salon: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await enable_booking(owner_engine, salon, auto_confirm=False)
    await make_staff(owner_engine, salon, "Айгуль")
    box, queue = await tools(owner_engine, salon)
    booked = await box.book_appointment(
        "Стрижка женская", TOMORROW, "15:00", "+7 701 123 45 67", contact_name="Алия"
    )
    assert booked.result["time"] == "15:00"
    assert "ждёт подтверждения" in booked.result["status"]
    assert {c["type"] for c in booked.context} == {"product", "appointment", "lead"}
    async with owner_engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT a.status, a.created_by, a.starts_at, l.total_kzt, l.delivery_at"
                    " FROM appointments a JOIN leads l ON l.id = a.lead_id WHERE a.tenant_id = :t"
                ),
                {"t": salon},
            )
        ).one()
    assert row.status == "pending" and row.created_by == "bot"
    assert row.starts_at == datetime(2026, 12, 23, 10, 0, tzinfo=UTC)
    assert row.total_kzt == 8000 and row.delivery_at == row.starts_at
    events = [job[1][1] for job in queue.jobs if job[0] == NOTIFY]
    assert events == ["booking.created"]

    again = await box.book_appointment("Стрижка женская", TOMORROW, "15:00", "+77011234567")
    assert again.result["note"] == "эта запись уже оформлена"
    assert await count(owner_engine, "appointments", salon) == 1
    assert await event_kinds(owner_engine, salon) == ["lead.created"]


async def test_time_outside_hours_or_too_soon_is_refused(
    salon: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль")
    box, _ = await tools(owner_engine, salon)
    late = await box.book_appointment("Стрижка женская", TOMORROW, "20:00", "+77011234567")
    assert "занято или недоступно" in late.result["error"]
    soon = await box.book_appointment("Стрижка женская", "2026-12-22", "09:30", "+77011234567")
    assert "error" in soon.result
    assert await count(owner_engine, "appointments", salon) == 0


async def test_two_customers_race_for_one_slot(salon: uuid.UUID, owner_engine: AsyncEngine) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль")
    first, _ = await tools(owner_engine, salon)
    second, _ = await tools(owner_engine, salon)
    results = await asyncio.gather(
        first.book_appointment("Стрижка женская", TOMORROW, "15:00", "+77011234567"),
        second.book_appointment("Стрижка женская", TOMORROW, "15:00", "+77017654321"),
    )
    failed = [r for r in results if "error" in r.result]
    assert len(failed) == 1
    assert failed[0].result["slots"]
    assert "15:00" not in [t for s in failed[0].result["slots"] for t in s["times"]]
    assert await count(owner_engine, "appointments", salon) == 1


async def test_second_staff_takes_the_same_time(
    salon: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль", position=0)
    await make_staff(owner_engine, salon, "Динара", position=1)
    first, _ = await tools(owner_engine, salon)
    second, _ = await tools(owner_engine, salon)
    a = await first.book_appointment("Стрижка женская", TOMORROW, "15:00", "+77011234567")
    b = await second.book_appointment("Стрижка женская", TOMORROW, "15:00", "+77017654321")
    assert (a.result["staff"], b.result["staff"]) == ("Айгуль", "Динара")


async def test_database_forbids_overlap(salon: uuid.UUID, owner_engine: AsyncEngine) -> None:
    staff_id = await make_staff(owner_engine, salon, "Айгуль")
    insert = text(
        "INSERT INTO appointments (tenant_id, staff_id, starts_at, ends_at, status)"
        " VALUES (:t, :s, :a, :b, :status)"
    )
    async with owner_engine.begin() as conn:
        await conn.execute(
            insert,
            {
                "t": salon,
                "s": staff_id,
                "a": datetime(2026, 12, 23, 10, tzinfo=UTC),
                "b": datetime(2026, 12, 23, 11, tzinfo=UTC),
                "status": "booked",
            },
        )
        await conn.execute(
            insert,
            {
                "t": salon,
                "s": staff_id,
                "a": datetime(2026, 12, 23, 10, 30, tzinfo=UTC),
                "b": datetime(2026, 12, 23, 11, 30, tzinfo=UTC),
                "status": "cancelled",
            },
        )
    with pytest.raises(IntegrityError, match="no_overlap"):
        async with owner_engine.begin() as conn:
            await conn.execute(
                insert,
                {
                    "t": salon,
                    "s": staff_id,
                    "a": datetime(2026, 12, 23, 10, 30, tzinfo=UTC),
                    "b": datetime(2026, 12, 23, 11, 30, tzinfo=UTC),
                    "status": "pending",
                },
            )


async def test_cancel_and_move_own_appointment(salon: uuid.UUID, owner_engine: AsyncEngine) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль")
    box, queue = await tools(owner_engine, salon)
    stranger, _ = await tools(owner_engine, salon)
    await box.book_appointment("Стрижка женская", TOMORROW, "15:00", "+77011234567")
    await stranger.book_appointment("Стрижка женская", TOMORROW, "17:00", "+77017654321")

    taken = await box.move_appointment(TOMORROW, "17:00")
    assert "занято" in taken.result["error"]
    moved = await box.move_appointment(TOMORROW, "12:00")
    assert moved.result["time"] == "12:00"
    assert "error" in (await stranger.cancel_appointment(number="ffffffff")).result
    cancelled = await box.cancel_appointment()
    assert cancelled.result["status"] == "запись отменена"
    assert "нет предстоящих" in (await box.cancel_appointment()).result["error"]
    events = [job[1][1] for job in queue.jobs if job[0] == NOTIFY]
    assert events == ["booking.created", "booking.moved", "booking.cancelled"]
    rows = await shop_events(owner_engine, salon)
    assert [r.kind for r in rows if r.subject_type == "appointment"] == [
        "visit.moved",
        "visit.cancelled",
    ]
    moved_from = next(r.data for r in rows if r.kind == "visit.moved")
    assert moved_from["starts_at"] == "2026-12-23T10:00:00+00:00"


async def test_sandbox_shows_booking_without_saving(
    salon: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль")
    box, queue = await tools(owner_engine, salon, sandbox=True)
    booked = await box.book_appointment("Стрижка женская", TOMORROW, "15:00", "+77011234567")
    assert booked.result["number"] == "проверка"
    assert booked.result["note"] == "песочница: запись не сохранена"
    assert await count(owner_engine, "appointments", salon) == 0
    assert await count(owner_engine, "leads", salon) == 0
    assert queue.jobs == []
    assert await count(owner_engine, "shop_events", salon) == 0


def test_staff_texts_for_booking_events() -> None:
    payload = {"service": "Стрижка", "when": "23.12 (ср) в 15:00", "staff": "Айгуль"}
    created = staff_text("booking.created", {**payload, "status": "pending"})
    assert created is not None and created.startswith("Новая запись — подтвердите")
    assert "/schedule" in (staff_text("booking.cancelled", payload) or "")
    moved = staff_text("booking.moved", {**payload, "before": "23.12 (ср) в 12:00"})
    assert moved is not None and "12:00 → 23.12" in moved


def understood(intent: str = "order") -> Understanding:
    return Understanding(lang="ru", intent=intent, complexity="low")


def call(name: str, **args: object) -> LLMResponse:
    return LLMResponse(
        model="gemini-3.5-flash-lite",
        tool_calls=[ToolCall(name, dict(args), signature=b"sig")],
        usage=Usage(10, 2),
    )


async def test_bot_offers_found_time_and_remembers_it(
    salon: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль")
    _, conversation_id = await make_conversation(owner_engine, salon)
    llm = FakeLLM(
        [
            understood(),
            call("find_slots", service="Стрижка женская", date=TOMORROW, part_of_day="day"),
            "Завтра свободно в 15:00 у Айгуль. Записать?",
            understood(),
            "Хорошо, записываю на 15:00, оставьте телефон.",
        ]
    )
    agent, _ = await make_agent(llm)
    first = await agent.run(tenant_id=salon, conversation_id=conversation_id, text="на завтра днём")
    assert first.reply == "Завтра свободно в 15:00 у Айгуль. Записать?"
    assert "book_appointment" in [t.name for t in llm.calls[1].tools]
    second = await agent.run(tenant_id=salon, conversation_id=conversation_id, text="давайте")
    assert second.reply == "Хорошо, записываю на 15:00, оставьте телефон."


async def test_bot_cannot_promise_time_it_did_not_find(
    salon: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await enable_booking(owner_engine, salon)
    await make_staff(owner_engine, salon, "Айгуль")
    _, conversation_id = await make_conversation(owner_engine, salon)
    invented = "Завтра свободно в 18:30."
    llm = FakeLLM([understood(), invented, invented])
    agent, _ = await make_agent(llm)
    result = await agent.run(tenant_id=salon, conversation_id=conversation_id, text="завтра?")
    assert result.reply != invented
    assert result.human_mode
