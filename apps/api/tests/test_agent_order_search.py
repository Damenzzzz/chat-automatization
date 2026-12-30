import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.understand import Understanding
from app.llm.fake import FakeLLM
from tests.agent_helpers import make_agent, make_conversation
from tests.fake_ml import make_shop

PRODUCTS = [
    {"sku": "FL-02", "name": "Букет из роз", "price": 27000, "stock": 4},
    {"sku": "FL-07", "name": "Тюльпаны жёлтые", "price": 9000, "stock": 10},
]


def order_step(trace: list[dict[str, Any]]) -> dict[str, Any]:
    return next(entry for entry in trace if entry["node"] == "order")


async def test_order_finds_named_product_before_reply(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(owner_engine, PRODUCTS)
    _, conversation_id = await make_conversation(owner_engine, tenant_id)
    asked = Understanding(lang="ru", intent="order", complexity="low", search_query="букет из роз")
    llm = FakeLLM([asked, "Букет из роз — 27 000 ₸. Назовите телефон для заявки."])
    agent, _ = await make_agent(llm)
    result = await agent.run(
        tenant_id=tenant_id, conversation_id=conversation_id, text="Хочу заказать букет из роз"
    )

    found = order_step(result.trace)
    assert found["query"] == "букет из роз"
    assert "FL-02" in found["found"]
    assert result.reply == "Букет из роз — 27 000 ₸. Назовите телефон для заявки."
    assert len(llm.calls) == 2
    assert "27000" in llm.calls[-1].messages[-1].text.replace(" ", "").replace("\u00a0", "")


async def test_order_follow_up_does_not_search_again(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(owner_engine, PRODUCTS)
    _, conversation_id = await make_conversation(owner_engine, tenant_id)
    first = Understanding(lang="ru", intent="product", complexity="low", search_query="букет роз")
    confirm = Understanding(
        lang="ru", intent="order", complexity="low", search_query="тюльпаны", follow_up=True
    )
    llm = FakeLLM([first, "Букет из роз — 27 000 ₸.", confirm, "Назовите телефон для заявки."])
    agent, _ = await make_agent(llm)
    run: dict[str, Any] = {"tenant_id": tenant_id, "conversation_id": conversation_id}
    await agent.run(**run, text="Сколько стоит букет роз?", external_id=uuid.uuid4().hex)
    result = await agent.run(**run, text="Беру, оформляйте", external_id=uuid.uuid4().hex)

    found = order_step(result.trace)
    assert found["query"] is None
    assert "FL-07" not in found["found"]
