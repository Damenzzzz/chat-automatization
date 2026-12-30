import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent import checks
from app.automations import self_check
from app.automations.base import Deps
from app.automations.runner import execute
from app.llm.fake import FakeLLM
from tests.conftest import RecordingQueue
from tests.fake_ml import make_shop

NOON = datetime(2026, 12, 28, 7, 0, tzinfo=UTC)
HOUR = timedelta(hours=1)


@pytest.fixture
def queue(monkeypatch: pytest.MonkeyPatch) -> RecordingQueue:
    recording = RecordingQueue()
    monkeypatch.setattr(self_check, "get_queue", lambda: recording)
    return recording


@pytest.fixture
def told(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    messages: list[str] = []

    async def send(
        tenant_id: uuid.UUID, body: str, adapters: Any, roles: tuple[str, ...] = ("owner",)
    ) -> int:
        messages.append(body)
        return 1

    monkeypatch.setattr(self_check, "send_owner_message", send)
    return messages


@pytest.fixture
async def shop(owner_engine: AsyncEngine) -> uuid.UUID:
    tenant_id = await make_shop(
        owner_engine, [{"sku": "PN-001", "name": "Розовые пионы", "price": 32000, "stock": 6}]
    )
    await run(
        owner_engine,
        "INSERT INTO automations (tenant_id, kind, enabled, settings, state)"
        " VALUES (:t, 'self_check', true, '{}', '{}')",
        t=tenant_id,
    )
    return tenant_id


async def run(engine: AsyncEngine, sql: str, **params: Any) -> None:
    async with engine.begin() as conn:
        await conn.execute(text(sql), params)


async def value(engine: AsyncEngine, sql: str, **params: Any) -> Any:
    async with engine.connect() as conn:
        return await conn.scalar(text(sql), params)


def answers(monkeypatch: pytest.MonkeyPatch, *correct: bool) -> None:
    async def autotest(agent: Any, llm: Any, tenant_id: uuid.UUID, count: int) -> dict[str, Any]:
        items = [
            {"question": f"Вопрос {i}", "correct": good, "usage": []}
            for i, good in enumerate(correct)
        ]
        return {
            "total": len(items),
            "correct": sum(correct),
            "plan_usage": {"thought_tokens": 1},
            "items": items,
        }

    monkeypatch.setattr(checks, "autotest", autotest)


async def check(shop: uuid.UUID, redis: Redis) -> str:
    agent: Any = None
    return await self_check.self_check(shop, agent, FakeLLM([]), redis, {})


async def test_check_waits_for_quiet_and_runs_once_per_change(
    owner_engine: AsyncEngine,
    redis: Redis,
    shop: uuid.UUID,
    queue: RecordingQueue,
    told: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    outbound: Any = None
    deps = Deps(redis, {}, outbound)

    async def tick(now: datetime) -> int:
        await execute(shop, "self_check", "schedule", deps, now)
        return len(queue.jobs)

    assert await tick(NOON) == 0
    assert await tick(NOON + HOUR) == 1
    assert queue.jobs[0][:2] == (self_check.SELF_CHECK, (str(shop),))
    answers(monkeypatch, True, True)
    assert await check(shop, redis) == "ok"
    assert told == []

    await run(owner_engine, "UPDATE products SET stock = 1, price = 5 WHERE tenant_id = :t", t=shop)
    assert await tick(NOON + 25 * HOUR) == 1

    await run(owner_engine, "UPDATE products SET name = 'Белые пионы' WHERE tenant_id = :t", t=shop)
    assert await tick(NOON + 27 * HOUR) == 1
    assert await tick(NOON + 28 * HOUR) == 2


async def test_second_check_waits_until_tomorrow_and_night_passes(
    owner_engine: AsyncEngine, redis: Redis, shop: uuid.UUID, queue: RecordingQueue
) -> None:
    outbound: Any = None
    deps = Deps(redis, {}, outbound)
    night = NOON + 12 * HOUR
    for now in (night, night + HOUR):
        await execute(shop, "self_check", "schedule", deps, now)
    assert queue.jobs == []
    await execute(shop, "self_check", "schedule", deps, NOON + 24 * HOUR)
    assert len(queue.jobs) == 1
    await run(owner_engine, "UPDATE products SET name = 'Розы' WHERE tenant_id = :t", t=shop)
    for hours in (26, 28):
        await execute(shop, "self_check", "schedule", deps, NOON + hours * HOUR)
    assert len(queue.jobs) == 1


async def test_owner_hears_only_about_mistakes(
    owner_engine: AsyncEngine,
    redis: Redis,
    shop: uuid.UUID,
    told: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answers(monkeypatch, True, False, True)
    assert await check(shop, redis) == "ok"
    assert len(told) == 1
    assert "верно 2 из 3" in told[0]
    assert "Вопрос 1" in told[0]
    assert "Вопрос 0" not in told[0]
    saved = await checks.last_check(redis, shop)
    assert saved is not None
    assert saved.report["correct"] == 2
    assert "thought_tokens" not in saved.report["plan_usage"]
    summary = "SELECT summary FROM automation_runs WHERE tenant_id = :t"
    assert await value(owner_engine, summary, t=shop) == "Верных ответов 2 из 3"
    assert (
        await value(owner_engine, "SELECT count(*) FROM notifications WHERE tenant_id = :t", t=shop)
        == 1
    )


async def test_check_without_model_is_skipped(redis: Redis, shop: uuid.UUID) -> None:
    agent: Any = None
    assert await self_check.self_check(shop, agent, None, redis, {}) == "skipped"
