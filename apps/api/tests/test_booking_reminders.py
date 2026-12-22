import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.automations.base import Deps
from app.automations.booking_reminders import BookingReminderSettings, reminder_kind
from app.automations.runner import due_automations, execute
from app.channels.types import OutgoingMessage
from tests.agent_helpers import make_conversation
from tests.booking_helpers import enable_booking, make_staff
from tests.channel_helpers import make_channel

# 11:00 в Алматы: не тихие часы.
NOW = datetime(2026, 12, 22, 6, 0, tzinfo=UTC)


class Outbox:
    def __init__(self) -> None:
        self.sent: list[tuple[uuid.UUID, str, OutgoingMessage]] = []

    async def send(self, channel_id: uuid.UUID, customer: str, message: OutgoingMessage) -> None:
        self.sent.append((channel_id, customer, message))


@pytest.fixture
def outbox() -> Outbox:
    return Outbox()


@pytest.fixture
def deps(redis: Redis, outbox: Outbox) -> Deps:
    return Deps(redis, {}, outbox)  # type: ignore[arg-type]


async def dialog(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    *,
    channel: str = "telegram",
    wrote_hours_ago: float = 2,
    lang: str | None = None,
) -> uuid.UUID:
    _, conversation_id = await make_conversation(engine, tenant_id)
    channel_id = await make_channel(engine, tenant_id, type_=channel)
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE customers SET channel = :ch, name = 'Алия', lang = :lang WHERE id ="
                " (SELECT customer_id FROM conversations WHERE id = :i)"
            ),
            {"ch": channel, "i": conversation_id, "lang": lang},
        )
        await conn.execute(
            text("UPDATE conversations SET channel_id = :c WHERE id = :i"),
            {"c": channel_id, "i": conversation_id},
        )
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                " VALUES (:t, :i, 'customer', 'Здравствуйте', :at)"
            ),
            {"t": tenant_id, "i": conversation_id, "at": NOW - timedelta(hours=wrote_hours_ago)},
        )
    return conversation_id


async def appointment(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    staff_id: uuid.UUID,
    conversation_id: uuid.UUID,
    *,
    in_hours: float,
    created_days_ago: float = 3,
    status: str = "booked",
) -> uuid.UUID:
    starts = NOW + timedelta(hours=in_hours)
    async with engine.begin() as conn:
        value: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO appointments (tenant_id, staff_id, conversation_id, starts_at,"
                " ends_at, status, created_by, service_name, created_at) VALUES (:t, :s, :c,"
                " :a, :b, :st, 'bot', 'Стрижка', :created) RETURNING id"
            ),
            {
                "t": tenant_id,
                "s": staff_id,
                "c": conversation_id,
                "a": starts,
                "b": starts + timedelta(hours=1),
                "st": status,
                "created": NOW - timedelta(days=created_days_ago),
            },
        )
    return value


@pytest.fixture
async def salon(owner_engine: AsyncEngine) -> tuple[uuid.UUID, uuid.UUID]:
    tenant_id, _ = await make_conversation(owner_engine)
    await enable_booking(owner_engine, tenant_id)
    return tenant_id, await make_staff(owner_engine, tenant_id, "Айгуль")


def test_reminder_kind_rules() -> None:
    settings = BookingReminderSettings(day_before=True, hours_before=2)

    def kind(left: float, age_hours: float = 72, **sent: Any) -> str | None:
        item = SimpleNamespace(
            starts_at=NOW + timedelta(hours=left),
            created_at=NOW - timedelta(hours=age_hours - left),
            reminded_day_at=sent.get("day"),
            reminded_soon_at=sent.get("soon"),
        )
        return reminder_kind(item, settings, NOW)  # type: ignore[arg-type]

    assert kind(30) is None
    assert kind(20) == "day"
    assert kind(20, day=NOW) is None
    assert kind(20, age_hours=22) is None  # записались меньше чем за сутки
    assert kind(1.5) == "soon"
    assert kind(1.5, soon=NOW) is None
    assert kind(1.5, age_hours=1.8) is None
    assert kind(-1) is None
    settings = BookingReminderSettings(day_before=False, hours_before=0)
    assert kind(1) is None and kind(20) is None


async def test_day_and_soon_reminders_go_once(
    salon: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine, deps: Deps, outbox: Outbox
) -> None:
    tenant_id, staff_id = salon
    first = await dialog(owner_engine, tenant_id)
    second = await dialog(owner_engine, tenant_id, lang="kk")
    await appointment(owner_engine, tenant_id, staff_id, first, in_hours=20)
    await appointment(owner_engine, tenant_id, staff_id, second, in_hours=1.5)

    run = await execute(tenant_id, "booking_reminders", "schedule", deps, now=NOW)
    assert run is not None and run.details["sent"] == 2
    texts = sorted(message.text or "" for _, _, message in outbox.sent)
    assert texts[0].startswith("Здравствуйте, Алия! Напоминаем о записи завтра в 07:00")
    assert texts[1].startswith("Сәлеметсіз бе, Алия!") and "бүгін сағат 12:30-де" in texts[1]

    again = await execute(tenant_id, "booking_reminders", "schedule", deps, now=NOW)
    assert again is None and len(outbox.sent) == 2
    async with owner_engine.connect() as conn:
        stored = await conn.scalar(
            text("SELECT count(*) FROM messages WHERE tenant_id = :t AND role = 'bot'"),
            {"t": tenant_id},
        )
    assert stored == 2


async def test_window_and_quiet_hours_are_respected(
    salon: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine, deps: Deps, outbox: Outbox
) -> None:
    tenant_id, staff_id = salon
    silent = await dialog(owner_engine, tenant_id, channel="whatsapp", wrote_hours_ago=30)
    cancelled = await dialog(owner_engine, tenant_id)
    await appointment(owner_engine, tenant_id, staff_id, silent, in_hours=20)
    await appointment(owner_engine, tenant_id, staff_id, cancelled, in_hours=20, status="cancelled")
    run = await execute(tenant_id, "booking_reminders", "manual", deps, now=NOW)
    assert run is not None and run.details == {"sent": 0, "skipped": 1, "failed": 0}

    awake = await dialog(owner_engine, tenant_id)
    await appointment(owner_engine, tenant_id, staff_id, awake, in_hours=10)
    night = NOW + timedelta(hours=12)  # 23:00 в Алматы
    quiet = await execute(tenant_id, "booking_reminders", "manual", deps, now=night)
    assert quiet is not None and quiet.summary.startswith("Тихие часы")
    assert outbox.sent == []


async def test_due_without_settings_row(
    salon: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine
) -> None:
    tenant_id, staff_id = salon
    conversation_id = await dialog(owner_engine, tenant_id)
    assert (tenant_id, "booking_reminders") not in await due_automations()
    real = datetime.now(UTC)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO appointments (tenant_id, staff_id, conversation_id, starts_at,"
                " ends_at, status, created_by) VALUES (:t, :s, :c, :a, :b, 'booked', 'bot')"
            ),
            {
                "t": tenant_id,
                "s": staff_id,
                "c": conversation_id,
                "a": real + timedelta(hours=3),
                "b": real + timedelta(hours=4),
            },
        )
    assert (tenant_id, "booking_reminders") in await due_automations()
