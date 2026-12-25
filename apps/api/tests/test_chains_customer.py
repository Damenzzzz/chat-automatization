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

from app.automations.base import Deps
from app.chains.engine import process_tenant
from tests.chain_helpers import FakeOutbound, chain_steps, customer_dialog, enable_chain

ALMATY = ZoneInfo("Asia/Almaty")


@pytest.fixture
def outbound() -> FakeOutbound:
    return FakeOutbound()


@pytest.fixture
def deps(redis: Redis, outbound: FakeOutbound) -> Deps:
    return Deps(redis, {}, outbound)  # type: ignore[arg-type]


def local(days: int, hour: int) -> datetime:
    today = datetime.now(ALMATY).replace(hour=hour, minute=0, second=0, microsecond=0)
    return (today + timedelta(days=days)).astimezone(UTC)


async def customer_wrote(engine: AsyncEngine, conversation_id: uuid.UUID, at: datetime) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                " SELECT tenant_id, id, 'customer', 'Здравствуйте', :at FROM conversations"
                " WHERE id = :c"
            ),
            {"c": conversation_id, "at": at},
        )


async def set_customer(engine: AsyncEngine, customer_id: uuid.UUID, **values: Any) -> None:
    sets = ", ".join(f"{k} = :{k}" for k in values)
    async with engine.begin() as conn:
        await conn.execute(
            text(f"UPDATE customers SET {sets} WHERE id = :i"),  # noqa: S608
            {"i": customer_id, **values},
        )


async def bought(
    engine: AsyncEngine, client: AsyncClient, tenant_id: uuid.UUID, conversation_id: uuid.UUID
) -> uuid.UUID:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO products (tenant_id, sku, name, price, category)"
                " VALUES (:t, 'B-1', 'Букет «Нежность»', 15000, 'Букеты')"
                " ON CONFLICT DO NOTHING"
            ),
            {"t": tenant_id},
        )
        items = [{"sku": "B-1", "name": "Букет «Нежность»", "qty": 1, "price": 15000}]
        lead_id: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO leads (tenant_id, conversation_id, items, total_kzt)"
                " VALUES (:t, :c, cast(:i AS jsonb), 15000) RETURNING id"
            ),
            {"t": tenant_id, "c": conversation_id, "i": json.dumps(items)},
        )
    done = await client.patch(f"/leads/{lead_id}", json={"status": "done"})
    assert done.status_code == 200, done.text
    return lead_id


async def tags(engine: AsyncEngine, customer_id: uuid.UUID) -> list[str]:
    async with engine.connect() as conn:
        value: list[str] = await conn.scalar(
            text("SELECT tags FROM customers WHERE id = :i"), {"i": customer_id}
        )
    return value


async def test_after_purchase_tags_and_asks_for_review_once(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    outbound: FakeOutbound,
) -> None:
    await enable_chain(owner_engine, owner, "after_purchase", mode="auto", review_days=3)
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    await bought(owner_engine, client, owner, conversation_id)
    noon = local(1, 12)
    await process_tenant(owner, deps, noon)
    steps = {s.step: s for s in await chain_steps(owner_engine, owner)}
    assert steps["tag"].status == "done" and steps["tag"].summary == "Метка «покупал: Букеты»"
    assert await tags(owner_engine, customer_id) == ["покупал: Букеты"]
    assert steps["review"].status == "scheduled"
    assert steps["review"].due_at == noon + timedelta(days=3)

    review_at = noon + timedelta(days=3)
    await customer_wrote(owner_engine, conversation_id, review_at - timedelta(hours=1))
    await process_tenant(owner, deps, review_at)
    await process_tenant(owner, deps, review_at + timedelta(minutes=1))
    review = {s.step: s for s in await chain_steps(owner_engine, owner)}["review"]
    assert review.status == "done" and "отзыв" in review.message
    assert len(outbound.sent) == 1 and outbound.sent[0][2] == review.message


async def test_after_purchase_waits_for_owner_or_window(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    outbound: FakeOutbound,
) -> None:
    await enable_chain(owner_engine, owner, "after_purchase", review_days=1)
    approve_id, approve_dialog = await customer_dialog(owner_engine, owner, name="Алия")
    await set_customer(owner_engine, approve_id, lang="kk")
    await bought(owner_engine, client, owner, approve_dialog)
    await process_tenant(owner, deps, local(1, 12))
    await customer_wrote(owner_engine, approve_dialog, local(2, 11))
    await process_tenant(owner, deps, local(2, 12))
    review = next(s for s in await chain_steps(owner_engine, owner) if s.step == "review")
    assert review.status == "needs_owner" and review.reason is None
    assert review.message.startswith("Сәлеметсіз бе")

    await enable_chain(owner_engine, owner, "after_purchase", review_days=1, mode="auto")
    closed_id, closed_dialog = await customer_dialog(
        owner_engine, owner, hours_ago=1, channel="whatsapp"
    )
    cancelled_id, cancelled_dialog = await customer_dialog(owner_engine, owner)
    await bought(owner_engine, client, owner, closed_dialog)
    cancelled_lead = await bought(owner_engine, client, owner, cancelled_dialog)
    await process_tenant(owner, deps, local(2, 12))
    await client.patch(f"/leads/{cancelled_lead}", json={"status": "cancelled"})
    await process_tenant(owner, deps, local(3, 12))
    reviews = {
        s.customer_id: s for s in await chain_steps(owner_engine, owner) if s.step == "review"
    }
    assert (reviews[closed_id].status, reviews[closed_id].reason) == ("needs_owner", "окно закрыто")
    assert reviews[closed_id].message
    assert (reviews[cancelled_id].status, reviews[cancelled_id].reason) == (
        "skipped",
        "заявка больше не выполнена",
    )
    assert outbound.sent == []


async def test_tag_limit_is_twenty(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, deps: Deps
) -> None:
    await enable_chain(owner_engine, owner, "after_purchase", review_days=0)
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    full = [f"метка {i}" for i in range(20)]
    await set_customer(owner_engine, customer_id, tags=full)
    await bought(owner_engine, client, owner, conversation_id)
    await process_tenant(owner, deps)
    [step] = await chain_steps(owner_engine, owner)
    assert step.status == "skipped" and await tags(owner_engine, customer_id) == full


async def visit(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    customer_id: uuid.UUID,
    conversation_id: uuid.UUID | None,
    starts_at: datetime,
) -> uuid.UUID:
    async with engine.begin() as conn:
        staff_id = await conn.scalar(
            text("SELECT id FROM staff WHERE tenant_id = :t LIMIT 1"), {"t": tenant_id}
        )
        if staff_id is None:
            staff_id = await conn.scalar(
                text("INSERT INTO staff (tenant_id, name) VALUES (:t, 'Айгуль') RETURNING id"),
                {"t": tenant_id},
            )
        appointment_id: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO appointments (tenant_id, staff_id, customer_id, conversation_id,"
                " starts_at, ends_at, service_name) VALUES (:t, :s, :cu, :co, :a,"
                " CAST(:a AS timestamptz) + interval '1 hour', 'Стрижка') RETURNING id"
            ),
            {
                "t": tenant_id,
                "s": staff_id,
                "cu": customer_id,
                "co": conversation_id,
                "a": starts_at,
            },
        )
    return appointment_id


async def test_after_visit_thanks_then_skips_repeat_when_rebooked(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    outbound: FakeOutbound,
) -> None:
    await client.put("/booking/settings", json={"enabled": True})
    await enable_chain(owner_engine, owner, "after_visit", mode="auto")
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    appointment = await visit(
        owner_engine, owner, customer_id, conversation_id, datetime.now(UTC) - timedelta(hours=2)
    )
    answer = await client.patch(f"/booking/appointments/{appointment}", json={"status": "done"})
    assert answer.status_code == 200, answer.text
    start = local(0, 12)
    await process_tenant(owner, deps, start)
    steps = {s.step: s for s in await chain_steps(owner_engine, owner)}
    assert steps["thanks"].due_at == start + timedelta(hours=3)
    assert steps["repeat"].due_at == start + timedelta(weeks=4)

    await customer_wrote(owner_engine, conversation_id, start + timedelta(hours=2))
    await process_tenant(owner, deps, start + timedelta(hours=3))
    await visit(owner_engine, owner, customer_id, None, start + timedelta(weeks=5))
    await process_tenant(owner, deps, start + timedelta(weeks=4))
    steps = {s.step: s for s in await chain_steps(owner_engine, owner)}
    assert steps["thanks"].status == "done" and len(outbound.sent) == 1
    assert (steps["repeat"].status, steps["repeat"].reason) == (
        "skipped",
        "клиент уже записался сам",
    )


async def offer_steps(engine: AsyncEngine, tenant_id: uuid.UUID) -> dict[Any, Any]:
    rows = await chain_steps(engine, tenant_id, "no_show")
    return {s.customer_id: s for s in rows if s.step == "offer"}


async def test_no_show_tags_and_offers_after_quiet_hours(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    outbound: FakeOutbound,
) -> None:
    await client.put("/booking/settings", json={"enabled": True})
    await enable_chain(owner_engine, owner, "no_show", mode="auto")
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    opted_id, opted_dialog = await customer_dialog(owner_engine, owner)
    await set_customer(owner_engine, opted_id, marketing_opt_out=True)
    for who, dialog in ((customer_id, conversation_id), (opted_id, opted_dialog)):
        appointment = await visit(
            owner_engine, owner, who, dialog, datetime.now(UTC) - timedelta(hours=1)
        )
        await client.patch(f"/booking/appointments/{appointment}", json={"status": "no_show"})
    night = local(1, 23)
    await customer_wrote(owner_engine, conversation_id, night - timedelta(hours=1))
    await customer_wrote(owner_engine, opted_dialog, night - timedelta(hours=1))
    await process_tenant(owner, deps, night)
    offers = {
        s.customer_id: s
        for s in await chain_steps(owner_engine, owner, "no_show")
        if s.step == "offer"
    }
    assert offers[customer_id].status == "scheduled"
    assert offers[customer_id].due_at == local(2, 9)
    assert await tags(owner_engine, customer_id) == ["не пришёл"]
    assert outbound.sent == []

    await process_tenant(owner, deps, local(2, 9))
    offers = {
        s.customer_id: s
        for s in await chain_steps(owner_engine, owner, "no_show")
        if s.step == "offer"
    }
    assert offers[customer_id].status == "done"
    assert (offers[opted_id].status, offers[opted_id].reason) == (
        "skipped",
        "покупатель отказался от рассылок",
    )
    assert [m for _, _, m in outbound.sent] == [offers[customer_id].message]


async def test_paused_bot_hands_message_to_owner(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, deps: Deps
) -> None:
    await client.put("/booking/settings", json={"enabled": True})
    await enable_chain(owner_engine, owner, "no_show", mode="auto", tag=False)
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    appointment = await visit(owner_engine, owner, customer_id, conversation_id, datetime.now(UTC))
    await client.patch(f"/booking/appointments/{appointment}", json={"status": "no_show"})
    async with owner_engine.begin() as conn:
        await conn.execute(text("UPDATE tenants SET bot_paused = true WHERE id = :t"), {"t": owner})
    await process_tenant(owner, deps, local(1, 12))
    [step] = await chain_steps(owner_engine, owner)
    assert (step.step, step.status, step.reason) == ("offer", "needs_owner", "бот на паузе")
