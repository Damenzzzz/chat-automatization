import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.guard import check_reply
from app.agent.prompt import ShopProfile, context_block
from app.agent.tools import ToolBox
from app.agent.understand import Slots, Understanding
from app.llm.fake import FakeLLM
from tests.agent_helpers import make_agent, make_conversation
from tests.conftest import RecordingQueue
from tests.fake_ml import FakeML, make_shop

CATALOG = [
    {"sku": "RS-101", "name": "Букет красных роз", "category": "Розы", "price": 24000, "stock": 0},
    {"sku": "PN-001", "name": "Букет пионов", "category": "Пионы", "price": 32000, "stock": 6},
    {"sku": "GF-601", "name": "Открытка", "category": "Открытки", "price": 1500, "stock": 40},
]


@pytest.fixture
async def shop(owner_engine: AsyncEngine) -> tuple[uuid.UUID, uuid.UUID]:
    tenant_id = await make_shop(owner_engine, CATALOG)
    _, conversation_id = await make_conversation(owner_engine, tenant_id)
    return tenant_id, conversation_id


def box(shop: tuple[uuid.UUID, uuid.UUID]) -> ToolBox:
    return ToolBox(shop[0], shop[1], FakeML(), RecordingQueue(), sandbox=True)


async def test_category_matches_by_part(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    found = await box(shop).search_products("букет", category="пион")
    assert [p["sku"] for p in found.result["products"]] == ["PN-001"]
    assert "note" not in found.result


async def test_unknown_category_is_dropped_with_note(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    found = await box(shop).search_products("букет", category="Тюльпаны")
    assert found.result["products"]
    assert "В категории «Тюльпаны» ничего нет" in found.result["note"]


async def test_budget_is_relaxed_and_said_out_loud(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    found = await box(shop).search_products("букет пионов", budget_max=1000)
    assert found.result["products"]
    assert "До 1 000 ₸ ничего не нашлось" in found.notes[0]
    assert check_reply("Пионы стоят 32 000 ₸.", found.context, ShopProfile(name="Цветы")).ok


async def test_out_of_stock_gets_alternatives(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    found = await box(shop).search_products("красные розы", category="Розы")
    skus = [p["sku"] for p in found.result["products"]]
    assert skus[0] == "RS-101"
    assert set(skus[1:]) == {"PN-001", "GF-601"}
    assert [c.get("alternative", False) for c in found.context] == [False, True, True]
    assert "похожие товары в наличии" in found.result["note"]
    block = context_block(lang="ru", intent="product", slots=None, context=found.context)
    assert "«Букет пионов» (похожий товар в наличии) — 32 000 ₸" in block


async def test_retrieve_passes_relax_note_to_model(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    understood = Understanding(
        lang="ru",
        intent="product",
        complexity="low",
        search_query="букет пионов",
        slots=Slots(budget_max=1000),
    )
    llm = FakeLLM([understood, "До 1 000 ₸ букетов нет, пионы стоят 32 000 ₸."])
    agent, _ = await make_agent(llm)
    result = await agent.run(tenant_id=shop[0], conversation_id=shop[1], text="Пионы до 1000?")
    assert "ближайшие варианты дороже" in llm.calls[1].messages[-1].text
    assert result.reply == "До 1 000 ₸ букетов нет, пионы стоят 32 000 ₸."


GADGETS = [
    {"sku": "JBL-520", "name": "Наушники JBL Tune", "price": 24990, "stock": 12},
    {"sku": "SN-100", "name": "Наушники Sony", "price": 15000, "stock": 3},
    {"sku": "CH-20W", "name": "Зарядное устройство", "price": 6990, "stock": 25},
    {"sku": "CS-01", "name": "Чехол силиконовый", "price": 4990, "stock": 15},
]


async def gadgets(engine: AsyncEngine, skus: set[str]) -> ToolBox:
    tenant_id = await make_shop(engine, [p for p in GADGETS if p["sku"] in skus])
    _, conversation_id = await make_conversation(engine, tenant_id)
    return ToolBox(tenant_id, conversation_id, FakeML(), RecordingQueue(), sandbox=True)


async def test_unrelated_cheap_goods_do_not_hide_the_asked_one(owner_engine: AsyncEngine) -> None:
    tools = await gadgets(owner_engine, {"JBL-520", "CH-20W", "CS-01"})
    found = await tools.search_products("JBL", budget_max=19990)
    assert found.result["products"][0]["sku"] == "JBL-520"
    assert "ничего не нашлось" in found.result["note"]


async def test_budget_stays_when_a_fitting_product_exists(owner_engine: AsyncEngine) -> None:
    tools = await gadgets(owner_engine, {"JBL-520", "SN-100", "CH-20W", "CS-01"})
    found = await tools.search_products("наушники", budget_max=19990)
    assert "JBL-520" not in [p["sku"] for p in found.result["products"]]
    assert "note" not in found.result
