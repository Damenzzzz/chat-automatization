import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.checks import save_check
from app.routers.bot_state import bot_status
from tests.billing_helpers import topup
from tests.conftest import FakeSender, create_user, login


async def run(engine: AsyncEngine, sql: str, **params: Any) -> None:
    async with engine.begin() as conn:
        await conn.execute(text(sql), params)


async def add_channel(
    engine: AsyncEngine, tenant_id: uuid.UUID, status: str = "active", paused: bool = False
) -> None:
    await run(
        engine,
        "INSERT INTO channels (tenant_id, type, status, paused) VALUES (:t, 'web', :s, :p)",
        t=tenant_id,
        s=status,
        p=paused,
    )


@pytest.mark.parametrize(
    ("paused", "working", "balance", "expected"),
    [
        (True, 0, 0, "paused"),
        (False, 0, 5000, "no_channel"),
        (False, 1, 0, "no_balance"),
        (False, 1, 2, "no_balance"),
        (False, 1, 3, "answering"),
    ],
)
def test_status_names_the_first_blocker(
    paused: bool, working: int, balance: int, expected: str
) -> None:
    assert bot_status(paused=paused, working=working, balance=balance, reply_price=3) == expected


async def test_empty_shop_has_nothing_ready(client: AsyncClient, owner: uuid.UUID) -> None:
    body = (await client.get("/bot-state")).json()
    assert body["status"] == "no_channel"
    assert body["profile"] is None
    assert body["check"] is None
    assert body["products"] == {"total": 0, "without_price": 0}
    assert body["chains"]["total"] >= body["chains"]["enabled"]


async def test_state_follows_the_shop(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await add_channel(owner_engine, owner)
    await add_channel(owner_engine, owner, paused=True)
    await add_channel(owner_engine, owner, status="error")
    await add_channel(owner_engine, owner, status="disabled")
    await run(
        owner_engine,
        "INSERT INTO products (tenant_id, name, price, is_active) VALUES"
        " (:t, 'Пионы', 15000, true), (:t, 'Розы', NULL, true), (:t, 'Снято', NULL, false)",
        t=owner,
    )
    await run(
        owner_engine,
        "INSERT INTO unanswered (tenant_id, question) VALUES (:t, 'Есть доставка?')",
        t=owner,
    )
    await run(
        owner_engine,
        "WITH c AS (INSERT INTO customers (tenant_id, channel, external_id)"
        " VALUES (:t, 'web', 's') RETURNING id),"
        " d AS (INSERT INTO conversations (tenant_id, customer_id, sandbox)"
        " SELECT :t, id, true FROM c RETURNING id)"
        " INSERT INTO unanswered (tenant_id, conversation_id, question)"
        " SELECT :t, id, 'Вопрос из песочницы' FROM d",
        t=owner,
    )
    await run(
        owner_engine,
        "INSERT INTO unanswered (tenant_id, question, created_at)"
        " VALUES (:t, 'Давний вопрос', now() - interval '40 days')",
        t=owner,
    )
    broke = (await client.get("/bot-state")).json()
    assert broke["status"] == "no_balance"

    await topup(owner_engine, owner, 5000)
    body = (await client.get("/bot-state")).json()
    assert body["status"] == "answering"
    assert body["balance_kzt"] == 5000
    assert body["channels"] == {"working": 1, "paused": 1, "broken": 1, "pending": 0}
    assert body["products"] == {"total": 2, "without_price": 1}
    assert body["knowledge"] == {"total": 0, "unanswered": 1}

    await client.patch("/shop", json={"bot_paused": True})
    assert (await client.get("/bot-state")).json()["status"] == "paused"


async def test_check_is_outdated_after_profile_change(
    client: AsyncClient, owner: uuid.UUID, redis: Redis
) -> None:
    profile: dict[str, Any] = {
        "tone": "Коротко",
        "greeting": None,
        "rules": {},
        "languages": ["ru"],
    }
    first = (await client.put("/bot-profile", json=profile)).json()
    await save_check(redis, owner, first["version"], {"total": 20, "correct": 18, "items": []})

    fresh = (await client.get("/bot-state")).json()["check"]
    assert (fresh["correct"], fresh["total"], fresh["outdated"]) == (18, 20, False)
    assert (await client.get("/sandbox/autotest")).json()["correct"] == 18

    await client.put("/bot-profile", json={**profile, "tone": "Подробно"})
    assert (await client.get("/bot-state")).json()["check"]["outdated"] is True


async def test_state_is_per_shop_and_open_to_manager(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine, redis: Redis
) -> None:
    rich, _, _ = await create_user(owner_engine)
    await add_channel(owner_engine, rich)
    await topup(owner_engine, rich, 9000)
    await save_check(redis, rich, None, {"total": 1, "correct": 1, "items": []})

    _, _, phone = await create_user(owner_engine, role="manager")
    await login(client, sender, phone)
    body = (await client.get("/bot-state")).json()
    assert body["status"] == "no_channel"
    assert body["balance_kzt"] == 0
    assert body["check"] is None


async def test_state_needs_login(client: AsyncClient) -> None:
    assert (await client.get("/bot-state")).status_code == 401
