import os
import statistics
import time
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.draft import draft_reply
from app.agent.prompt import money
from app.agent.sandbox import sandbox_conversation
from app.agent.understand import Understanding
from app.catalog.reindex import reindex_tenant
from app.db.session import get_engine, tenant_session
from app.demo.service import ensure_demo_shop
from app.llm.fake import FakeCall, FakeLLM
from app.models import Product
from app.search import search_kb, search_products
from app.seed import DEMO_TENANT_ID
from tests.agent_helpers import make_agent
from tests.conftest import RecordingQueue, create_user
from tests.fake_ml import FakeML, PoolTrackingML, make_shop
from tests.test_conversations_api import _dialog

TURNS = int(os.environ.get("TURN_COST_TURNS", "5"))
QUERY_CEILING = 60


@contextmanager
def count_queries() -> Iterator[list[str]]:
    statements: list[str] = []
    engine = get_engine().sync_engine

    def record(*args: Any) -> None:
        statements.append(args[2])

    event.listen(engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", record)


@pytest.mark.parametrize("kind", ["products", "kb"])
async def test_search_releases_connection_while_ml_works(
    owner_engine: AsyncEngine, kind: str
) -> None:
    tenant_id = await make_shop(
        owner_engine,
        [{"name": "Розовые пионы", "price": 1000}, {"name": "Белые пионы", "price": 2000}],
        kb=[
            {"source": "care", "title": "Пионы", "text": "Уход за пионами"},
            {"source": "vase", "title": "Ваза", "text": "Пионы в вазе"},
        ],
    )
    ml = PoolTrackingML()
    search = search_products if kind == "products" else search_kb
    result = await search(tenant_id, "пионы", ml=ml)

    assert result.items
    assert ml.connections == [("embed", 0), ("rerank", 0)]


async def test_draft_releases_connection_while_llm_works(owner_engine: AsyncEngine) -> None:
    shop_id, *_ = await create_user(owner_engine)
    conversation_id = await _dialog(owner_engine, shop_id)
    held: list[int] = []

    def answer(call: FakeCall) -> str:
        held.append(get_engine().pool.checkedout())  # type: ignore[attr-defined]
        return "Проверю наличие."

    draft = await draft_reply(shop_id, conversation_id, FakeLLM([answer]), PoolTrackingML())

    assert draft.text == "Проверю наличие."
    assert held == [0]


async def test_sandbox_turn_cost_on_demo_shop(owner_engine: AsyncEngine) -> None:
    await ensure_demo_shop(RecordingQueue())
    await reindex_tenant(DEMO_TENANT_ID, FakeML())
    async with tenant_session(DEMO_TENANT_ID) as session:
        product = await session.scalar(select(Product).where(Product.sku == "PN-001"))
    assert product is not None and product.price is not None
    reply = f"{product.name} — {money(product.price)}."
    understanding = Understanding(
        lang="ru", intent="product", complexity="low", search_query=product.name
    )

    timings: list[float] = []
    queries: list[int] = []
    ml = PoolTrackingML()
    for turn in range(TURNS):
        agent, _ = await make_agent(FakeLLM([understanding, reply]), ml)
        conversation_id = await sandbox_conversation(DEMO_TENANT_ID, f"cost-{turn}")
        with count_queries() as statements:
            started = time.perf_counter()
            result = await agent.run(
                tenant_id=DEMO_TENANT_ID,
                conversation_id=conversation_id,
                text=f"Сколько стоят {product.name.lower()}?",
                sandbox=True,
            )
            timings.append((time.perf_counter() - started) * 1000)
        assert result.reply == reply
        queries.append(len(statements))

    print(
        f"turn-cost ms_median={statistics.median(timings):.1f}"
        f" queries={queries[-1]} ml_connections={sorted(set(ml.connections))}"
    )
    assert ml.connections and all(held == 0 for _, held in ml.connections)
    assert max(queries) <= QUERY_CEILING
