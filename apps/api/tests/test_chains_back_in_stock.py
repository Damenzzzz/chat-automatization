import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.nodes import tools_for
from app.agent.prompt import ShopProfile, load_profile
from app.agent.tools import ToolBox
from app.automations.base import Deps
from app.chains.engine import process_tenant
from app.chains.waits import add_wait
from app.db.session import tenant_session
from app.llm import ToolCall
from app.routers.automations import get_deps, get_light_deps
from tests.chain_helpers import FakeOutbound, chain_steps, customer_dialog, enable_chain
from tests.conftest import RecordingQueue
from tests.fake_ml import FakeML

ALMATY = ZoneInfo("Asia/Almaty")


@pytest.fixture
def outbound() -> FakeOutbound:
    return FakeOutbound()


@pytest.fixture
def deps(redis: Redis, outbound: FakeOutbound, app: FastAPI) -> Deps:
    made = Deps(redis, {}, outbound)  # type: ignore[arg-type]
    app.dependency_overrides[get_deps] = lambda: made
    app.dependency_overrides[get_light_deps] = lambda: made
    return made


def noon() -> datetime:
    today = datetime.now(ALMATY).replace(hour=12, minute=0, second=0, microsecond=0)
    return today.astimezone(UTC)


async def sold_out(client: AsyncClient, name: str, sku: str) -> dict[str, Any]:
    created = await client.post("/products", json={"name": name, "sku": sku, "stock": 0})
    assert created.status_code == 201, created.text
    product: dict[str, Any] = created.json()
    return product


async def waits(engine: AsyncEngine, tenant_id: uuid.UUID) -> list[tuple[str, uuid.UUID]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT status, customer_id FROM product_waits WHERE tenant_id = :t"),
            {"t": tenant_id},
        )
        return [(r.status, r.customer_id) for r in rows]


async def test_tool_is_offered_only_with_chain_on(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    assert "notify_when_available" not in {t.name for t in tools_for(ShopProfile(name="М"))}
    with_waits = tools_for(ShopProfile(name="М", booking=True, waits=True))
    assert {"notify_when_available", "find_slots"} <= {t.name for t in with_waits}
    async with tenant_session(owner) as session:
        assert (await load_profile(session, owner)).waits is False
    await client.put("/chains/back_in_stock", json={"enabled": True})
    async with tenant_session(owner) as session:
        assert (await load_profile(session, owner)).waits is True


async def test_tool_saves_wait_only_for_sold_out_product_outside_sandbox(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await client.post("/products", json={"name": "Пионы", "sku": "P-1", "stock": 0})
    await client.post("/products", json={"name": "Розы", "sku": "R-1", "stock": 4})
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    box = ToolBox(owner, conversation_id, FakeML(), RecordingQueue())
    closed = await box.run(ToolCall("notify_when_available", {"sku": "P-1"}))
    assert "выключен" in closed.result["error"]

    await enable_chain(owner_engine, owner, "back_in_stock")
    _, sandbox_dialog = await customer_dialog(owner_engine, owner)
    sandbox = ToolBox(owner, sandbox_dialog, FakeML(), RecordingQueue(), sandbox=True)
    tried = await sandbox.run(ToolCall("notify_when_available", {"sku": "P-1"}))
    assert tried.result["note"] == "песочница: лист ожидания не сохранён"
    assert await waits(owner_engine, owner) == []

    saved = await box.run(ToolCall("notify_when_available", {"sku": "p1"}))
    assert saved.result["ok"] is True and "note" not in saved.result
    again = await box.run(ToolCall("notify_when_available", {"sku": "P-1"}))
    assert again.result["note"] == "покупатель уже ждёт этот товар"
    in_stock = await box.run(ToolCall("notify_when_available", {"sku": "R-1"}))
    assert "error" in in_stock.result
    unknown = await box.run(ToolCall("notify_when_available", {"sku": "X-9"}))
    assert "error" in unknown.result
    assert await waits(owner_engine, owner) == [("active", customer_id)]


async def test_back_in_stock_asks_owner_then_sends_and_closes_wait(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    outbound: FakeOutbound,
) -> None:
    await enable_chain(owner_engine, owner, "back_in_stock")
    product = (
        await client.post("/products", json={"name": "Пионы", "sku": "P-1", "stock": 0})
    ).json()
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    box = ToolBox(owner, conversation_id, FakeML(), RecordingQueue())
    await box.run(ToolCall("notify_when_available", {"sku": "P-1"}))
    await client.patch(f"/products/{product['id']}", json={"stock": 5})
    await process_tenant(owner, deps)
    await client.patch(f"/products/{product['id']}", json={"stock": 0})
    await client.patch(f"/products/{product['id']}", json={"stock": 3})
    await process_tenant(owner, deps)
    [step] = await chain_steps(owner_engine, owner)
    assert step.status == "needs_owner" and step.customer_id == customer_id
    assert step.message == "Здравствуйте! «Пионы» снова в наличии. Оформить для вас?"
    assert outbound.sent == []

    approved = await client.post(f"/chains/steps/{step.id}/approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "done"
    assert [m for _, _, m in outbound.sent] == [step.message]
    assert await waits(owner_engine, owner) == [("notified", customer_id)]


async def test_auto_mode_ignores_ad_opt_out_and_skips_sold_out_again(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    outbound: FakeOutbound,
) -> None:
    await enable_chain(owner_engine, owner, "back_in_stock", mode="auto")
    first = (
        await client.post("/products", json={"name": "Пионы", "sku": "P-1", "stock": 0})
    ).json()
    second = (
        await client.post("/products", json={"name": "Лилии", "sku": "L-1", "stock": 0})
    ).json()
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE customers SET marketing_opt_out = true, lang = 'kk' WHERE id = :c"),
            {"c": customer_id},
        )
    box = ToolBox(owner, conversation_id, FakeML(), RecordingQueue())
    for sku in ("P-1", "L-1"):
        await box.run(ToolCall("notify_when_available", {"sku": sku}))
    await client.patch(f"/products/{first['id']}", json={"stock": 2})
    await process_tenant(owner, deps, noon())
    await client.patch(f"/products/{second['id']}", json={"stock": 2})
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE products SET stock = 0 WHERE id = :p"), {"p": uuid.UUID(second["id"])}
        )
    await process_tenant(owner, deps, noon() + timedelta(minutes=1))
    steps = {s.link_id: s for s in await chain_steps(owner_engine, owner)}
    assert steps[uuid.UUID(first["id"])].status == "done"
    assert (steps[uuid.UUID(second["id"])].status, steps[uuid.UUID(second["id"])].reason) == (
        "skipped",
        "товар снова закончился",
    )
    assert [m for _, _, m in outbound.sent] == [
        "Сәлеметсіз бе! «Пионы» қайтадан сатылымда. Сізге рәсімдейік пе?"
    ]
    assert sorted(s for s, _ in await waits(owner_engine, owner)) == ["active", "notified"]


async def test_wait_survives_generic_plan_on_one_connection(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    created = await client.post("/products", json={"name": "Пионы", "sku": "P-1", "stock": 0})
    product_id = uuid.UUID(created.json()["id"])
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    async with tenant_session(owner) as session:
        added = [
            await add_wait(session, owner, product_id, customer_id, conversation_id)
            for _ in range(20)
        ]
    assert added[0] is not None and not any(added[1:])
