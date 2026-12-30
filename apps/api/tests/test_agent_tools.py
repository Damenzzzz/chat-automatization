import uuid
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.tools import NOTIFY, ToolBox
from app.agent.understand import Slots, Understanding
from app.llm import ToolCall
from app.llm.fake import FakeLLM
from tests.agent_helpers import make_agent, make_conversation
from tests.conftest import RecordingQueue
from tests.fake_ml import FakeML, make_shop

CATALOG = [
    {"sku": "PN-001", "name": "Букет из 15 розовых пионов", "price": 32000, "stock": 6},
    {"sku": "RS-101", "name": "Букет из 25 красных роз", "price": 24000, "stock": 0},
    {"sku": "GF-601", "name": "Открытка ручной работы", "price": 1500, "stock": 40},
]
KB = [{"source": "delivery", "title": "Доставка", "text": "Доставка по Алматы 2 000 ₸"}]


@pytest.fixture
async def shop(owner_engine: AsyncEngine) -> tuple[uuid.UUID, uuid.UUID]:
    tenant_id = await make_shop(owner_engine, CATALOG, kb=KB)
    _, conversation_id = await make_conversation(owner_engine, tenant_id)
    return tenant_id, conversation_id


def box(
    shop: tuple[uuid.UUID, uuid.UUID], *, sandbox: bool = False
) -> tuple[ToolBox, RecordingQueue]:
    queue = RecordingQueue()
    return ToolBox(shop[0], shop[1], FakeML(), queue, sandbox=sandbox), queue


async def _count(engine: AsyncEngine, table: str, tenant_id: uuid.UUID) -> int:
    async with engine.connect() as conn:
        value: int = await conn.scalar(
            text(f"SELECT count(*) FROM {table} WHERE tenant_id = :t"),  # noqa: S608
            {"t": tenant_id},
        )
        return value


async def test_search_products_tool(
    shop: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine
) -> None:
    tools, _ = box(shop)
    outcome = await tools.search_products("розовые пионы", budget_max=30000)
    first, *rest = outcome.result["products"]
    assert first["sku"] == "PN-001"
    assert "ничего не нашлось" in outcome.result["note"]
    assert all(p["price"] <= 30000 for p in rest)
    assert outcome.context and outcome.context[0]["type"] == "product"
    assert await _count(owner_engine, "search_log", shop[0]) == 1

    sandbox_tools, _ = box(shop, sandbox=True)
    await sandbox_tools.search_products("пионы")
    assert await _count(owner_engine, "search_log", shop[0]) == 1


async def test_get_product_and_kb(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    tools, _ = box(shop)
    found = await tools.get_product("pn 001")
    assert found.result["product"]["price"] == 32000
    assert "category" not in found.result["product"]
    assert found.context[0]["sku_norm"] == "PN001"
    assert "error" in (await tools.get_product("ZZ-999")).result
    kb = await tools.search_kb("сколько стоит доставка")
    assert kb.result["articles"][0]["source"] == "delivery"


async def test_search_keeps_availability_with_blank_metadata(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(
        owner_engine, [{"name": "Альстромерии", "category": " ", "price": None, "stock": 0}]
    )
    shop = await make_conversation(owner_engine, tenant_id)
    tools, _ = box(shop)
    found = await tools.search_products("альстромерии")
    assert found.result["products"] == [{"name": "Альстромерии", "price": None, "stock": 0}]


async def test_create_lead_prices_from_db(
    shop: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine
) -> None:
    tools, queue = box(shop)
    outcome = await tools.create_lead(
        items=[{"sku": "PN-001", "qty": 2}, {"sku": "gf601"}],
        contact_phone="8 700 123 45 67",
        contact_name="Айгерим",
        address="Абая 10",
        delivery_time="сегодня к 18:00",
    )
    assert outcome.result["total_kzt"] == 2 * 32000 + 1500
    assert [c["type"] for c in outcome.context][-1] == "lead"
    async with owner_engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT contact_phone, delivery_note, total_kzt FROM leads WHERE tenant_id = :t"
                ),
                {"t": shop[0]},
            )
        ).one()
    assert row == ("+77001234567", "сегодня к 18:00", 65500)
    assert queue.jobs == [(NOTIFY, (str(shop[0]), "lead.created", queue.jobs[0][1][2]))]


async def test_create_lead_validation(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    tools, queue = box(shop)
    assert "error" in (await tools.create_lead([{"sku": "PN-001"}], "123")).result
    assert "error" in (await tools.create_lead([{"sku": "XX-1"}], "+77001234567")).result
    assert "error" in (await tools.create_lead([], "+77001234567")).result
    assert queue.jobs == []


async def test_sandbox_lead_does_not_notify(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    tools, queue = box(shop, sandbox=True)
    outcome = await tools.create_lead([{"sku": "PN-001"}], "+77001234567")
    assert outcome.result["total_kzt"] == 32000
    assert queue.jobs == []


async def test_handoff_tool(shop: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine) -> None:
    tools, queue = box(shop)
    outcome = await tools.handoff("жалоба")
    assert outcome.human_mode
    async with owner_engine.connect() as conn:
        mode = await conn.scalar(
            text("SELECT mode FROM conversations WHERE id = :c"), {"c": shop[1]}
        )
    assert mode == "human"
    assert queue.jobs[0][1][1] == "handoff"


async def test_run_dispatch_errors(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    tools, _ = box(shop)
    assert "error" in (await tools.run(ToolCall("drop_tables", {}))).result
    missing = await tools.run(ToolCall("get_product", {"bad": 1}))
    assert missing.result["error"].startswith("неверные аргументы: sku")
    wrong = await tools.run(ToolCall("search_products", {"query": "пионы", "budget_max": "дёшево"}))
    assert "budget_max" in wrong.result["error"]
    ok = await tools.run(ToolCall("get_product", {"sku": "RS-101"}))
    assert ok.result["product"]["stock"] == 0


async def test_run_coerces_model_arguments(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    tools, _ = box(shop)
    found = await tools.run(
        ToolCall("search_products", {"query": "букет", "budget_max": "25к", "extra": True})
    )
    prices = [p["price"] for p in found.result["products"]]
    assert prices and max(prices) <= 25000
    lead = await tools.run(
        ToolCall(
            "create_lead",
            {"items": [{"sku": "PN-001", "qty": "2 шт"}], "contact_phone": "+77011234567"},
        )
    )
    assert lead.result["total_kzt"] == 64000


async def test_tool_failure_does_not_break_turn(
    shop: tuple[uuid.UUID, uuid.UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    tools, _ = box(shop)

    async def broken(*args: object, **kwargs: object) -> None:
        raise RuntimeError("база недоступна")

    monkeypatch.setattr("app.agent.tools.search_products", broken)
    outcome = await tools.run(ToolCall("search_products", {"query": "пионы"}))
    assert outcome.result["error"].startswith("инструмент временно недоступен")
    assert outcome.context == []


async def test_retrieve_node_puts_products_in_context(
    shop: tuple[uuid.UUID, uuid.UUID],
) -> None:
    tenant_id, conversation_id = shop
    llm = FakeLLM(
        [
            Understanding(
                lang="ru",
                intent="product",
                complexity="low",
                slots=Slots(sku="RS-101"),
                search_query="пионы",
            ),
            "Ответ",
        ]
    )
    agent, _ = await make_agent(llm)
    result = await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text="пионы?")
    retrieve = next(t for t in result.trace if t["node"] == "retrieve")
    assert retrieve["found"][0] == "RS-101"
    assert "PN-001" in retrieve["found"]


async def test_handoff_intent_switches_mode(
    shop: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine
) -> None:
    tenant_id, conversation_id = shop
    llm = FakeLLM([Understanding(lang="ru", intent="human", complexity="low"), "Зову менеджера"])
    agent, queue = await make_agent(llm)
    result = await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text="менеджер")
    assert result.human_mode
    assert queue.jobs[0][1][1] == "handoff"
    second = await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text="алло")
    assert second.reply is None


async def _leads(engine: AsyncEngine, tenant_id: uuid.UUID) -> list[tuple[str | None, int]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT address, total_kzt FROM leads WHERE tenant_id = :t ORDER BY created_at"),
            {"t": tenant_id},
        )
        return [tuple(r) for r in rows]


async def test_repeated_lead_is_not_duplicated(
    shop: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine
) -> None:
    tools, queue = box(shop)
    first = await tools.create_lead(
        [{"sku": "PN-001", "qty": 2}], "+77001234567", address="Абая 10"
    )
    again = await tools.create_lead([{"sku": "pn001", "qty": 2}], "8 700 123 45 67")

    assert again.result["lead_number"] == first.result["lead_number"]
    assert "уже оформлена" in again.result["note"]
    assert again.context[-1]["type"] == "lead"
    assert await _leads(owner_engine, shop[0]) == [("Абая 10", 64000)]
    assert [job[1][1] for job in queue.jobs] == ["lead.created"]

    fixed = await tools.create_lead(
        [{"sku": "PN-001", "qty": 2}], "+77001234567", address="Достык 5"
    )
    assert fixed.result["lead_number"] == first.result["lead_number"]
    assert await _leads(owner_engine, shop[0]) == [("Достык 5", 64000)]
    assert [job[1][1] for job in queue.jobs] == ["lead.created", "lead.updated"]


async def test_other_basket_or_closed_lead_creates_new(
    shop: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine
) -> None:
    tools, _ = box(shop)
    await tools.create_lead([{"sku": "PN-001"}], "+77001234567")
    await tools.create_lead([{"sku": "PN-001", "qty": 3}], "+77001234567")
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE leads SET status = 'done' WHERE tenant_id = :t"), {"t": shop[0]}
        )
    await tools.create_lead([{"sku": "PN-001"}], "+77001234567")
    assert [total for _, total in await _leads(owner_engine, shop[0])] == [32000, 96000, 32000]


async def test_lead_finds_item_without_sku_by_exact_name(owner_engine: AsyncEngine) -> None:
    services: list[dict[str, Any]] = [
        {"sku": None, "name": "Маникюр с покрытием", "price": 8000, "stock": None},
        {"sku": "ST-1", "name": "Стрижка", "price": 5000, "stock": None},
    ]
    tenant_id = await make_shop(owner_engine, services)
    _, conversation_id = await make_conversation(owner_engine, tenant_id)
    tools, _ = box((tenant_id, conversation_id))
    booked = await tools.create_lead(
        [{"sku": "маникюр с  покрытием"}, {"sku": "st 1"}],
        "+77001234567",
        delivery_time="в субботу после 15:00",
    )
    assert booked.result["total_kzt"] == 13000
    again = await tools.create_lead([{"sku": "Маникюр"}], "+77001234567")
    assert "error" in again.result
    assert len(await _leads(owner_engine, tenant_id)) == 1
