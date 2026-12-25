import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, ClassVar

import pytest
from pydantic import BaseModel
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.automations.base import Context, Deps
from app.chains import engine
from app.chains.base import Chain, Plan
from app.chains.events import emit
from app.chains.registry import CHAINS
from app.chains.steps import finish
from app.db.session import tenant_session
from app.models import ChainStep, Lead, ShopEvent
from tests.agent_helpers import make_conversation
from tests.chain_helpers import FakeOutbound


class Nothing(BaseModel):
    pass


class Probe(Chain[Nothing]):
    kind = "question_repeat"
    title = "Проба"
    when = "проба"
    then = ("проба",)
    events = frozenset({"lead.created"})
    steps: ClassVar[dict[str, str]] = {"now": "Сразу", "later": "Потом"}
    default_enabled = True
    settings_model = Nothing

    def __init__(self) -> None:
        self.wait = False
        self.broken = False
        self.runs: list[str] = []

    async def plan(self, ctx: Context, event: ShopEvent, settings: Nothing) -> list[Plan] | None:
        if self.wait:
            return None
        return [
            Plan("now", ctx.now, "сразу"),
            Plan("later", ctx.now + timedelta(days=1), "потом"),
        ]

    async def run(self, ctx: Context, step: ChainStep, settings: Nothing) -> None:
        self.runs.append(step.step)
        await asyncio.sleep(0.05)
        if self.broken:
            step.summary = "не сохранится"
            raise RuntimeError("boom")
        finish(step, "done", ctx.now, summary="готово")


@pytest.fixture
def probe(monkeypatch: pytest.MonkeyPatch) -> Probe:
    chain = Probe()
    monkeypatch.setitem(CHAINS, "question_repeat", chain)
    return chain


@pytest.fixture
def deps(redis: Redis) -> Deps:
    return Deps(redis, {}, FakeOutbound())  # type: ignore[arg-type]


async def new_event(engine_: AsyncEngine) -> tuple[uuid.UUID, uuid.UUID]:
    tenant_id, conversation_id = await make_conversation(engine_)
    async with tenant_session(tenant_id) as session:
        lead = Lead(tenant_id=tenant_id, conversation_id=conversation_id, total_kzt=100)
        session.add(lead)
        row = emit(session, "lead.created", lead)
        assert row is not None
    return tenant_id, row.id


async def steps(engine_: AsyncEngine, tenant_id: uuid.UUID) -> list[Any]:
    async with engine_.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT step, status, summary, reason FROM chain_steps"
                " WHERE tenant_id = :t ORDER BY due_at"
            ),
            {"t": tenant_id},
        )
        return list(rows)


async def test_event_plans_steps_once_and_runs_due_ones(
    owner_engine: AsyncEngine, probe: Probe, deps: Deps
) -> None:
    tenant_id, event_id = await new_event(owner_engine)
    assert tenant_id in await engine.due_chains()
    assert await engine.process_tenant(tenant_id, deps) == 2
    assert [(s.step, s.status, s.summary) for s in await steps(owner_engine, tenant_id)] == [
        ("now", "done", "готово"),
        ("later", "scheduled", "потом"),
    ]
    assert tenant_id not in await engine.due_chains()

    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE shop_events SET handled_at = NULL WHERE id = :e"), {"e": event_id}
        )
    await engine.process_tenant(tenant_id, deps)
    assert len(await steps(owner_engine, tenant_id)) == 2
    assert probe.runs == ["now"]

    await engine.process_tenant(tenant_id, deps, datetime.now(UTC) + timedelta(days=2))
    assert probe.runs == ["now", "later"]


async def test_disabled_chain_ignores_event_and_skips_due_steps(
    owner_engine: AsyncEngine, probe: Probe, deps: Deps
) -> None:
    tenant_id, _ = await new_event(owner_engine)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO chains (tenant_id, kind, enabled)"
                " VALUES (:t, 'question_repeat', false)"
            ),
            {"t": tenant_id},
        )
    await engine.process_tenant(tenant_id, deps)
    assert await steps(owner_engine, tenant_id) == []
    assert tenant_id not in await engine.due_chains()

    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE chains SET enabled = true WHERE tenant_id = :t"), {"t": tenant_id}
        )
        await conn.execute(
            text("UPDATE shop_events SET handled_at = NULL WHERE tenant_id = :t"), {"t": tenant_id}
        )
    probe.broken = True
    await engine.process_tenant(tenant_id, deps)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE chains SET enabled = false WHERE tenant_id = :t"), {"t": tenant_id}
        )
    await engine.process_tenant(tenant_id, deps, datetime.now(UTC) + timedelta(days=2))
    assert [
        (s.step, s.status, s.summary, s.reason) for s in await steps(owner_engine, tenant_id)
    ] == [
        ("now", "failed", "сразу", "ошибка при выполнении"),
        ("later", "skipped", "потом", "цепочка выключена"),
    ]


async def test_waiting_event_stays_until_ready_or_stale(
    owner_engine: AsyncEngine, probe: Probe, deps: Deps
) -> None:
    probe.wait = True
    tenant_id, _ = await new_event(owner_engine)
    assert await engine.process_tenant(tenant_id, deps) == 0
    assert tenant_id in await engine.due_chains()
    later = datetime.now(UTC) + engine.STALE_DEFER + timedelta(minutes=1)
    assert await engine.process_tenant(tenant_id, deps, later) == 1
    assert tenant_id not in await engine.due_chains()


async def test_parallel_workers_run_a_step_once(
    owner_engine: AsyncEngine, probe: Probe, deps: Deps
) -> None:
    tenant_id, _ = await new_event(owner_engine)
    await engine.plan_events(tenant_id, deps, datetime.now(UTC))
    moment = datetime.now(UTC) + timedelta(days=2)
    await asyncio.gather(*(engine.run_steps(tenant_id, deps, moment) for _ in range(3)))
    assert sorted(probe.runs) == ["later", "now"]


async def test_purge_drops_only_old_handled_events(
    owner_engine: AsyncEngine, probe: Probe, deps: Deps
) -> None:
    tenant_id, old = await new_event(owner_engine)
    _, fresh = await new_event(owner_engine)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE shop_events SET handled_at = now() - interval '91 days' WHERE id = :e"),
            {"e": old},
        )
    assert await engine.purge_events(90) >= 1
    async with owner_engine.connect() as conn:
        left = set(await conn.scalars(text("SELECT id FROM shop_events")))
    assert old not in left and fresh in left
    assert tenant_id
