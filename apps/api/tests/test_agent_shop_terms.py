import json
import uuid
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.understand import Understanding, shop_terms
from app.llm.fake import FakeLLM
from tests.agent_helpers import make_agent, make_conversation, nodes
from tests.fake_ml import make_shop

RULES = {
    "delivery": "Доставка по Алматы 2 000 ₸, от 30 000 ₸ бесплатно.",
    "payment": "Kaspi перевод или наличные курьеру.",
    "discounts": "",
    "returns": "Возврат обсуждает менеджер.",
}
NO_ANSWER = "В базе знаний нет ответа"


async def shop(engine: AsyncEngine, rules: dict[str, Any]) -> tuple[uuid.UUID, uuid.UUID]:
    tenant_id = await make_shop(
        engine, [{"sku": "FL-02", "name": "Букет из роз", "price": 27000, "stock": 4}]
    )
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO bot_profiles (tenant_id, version, is_active, tone, rules) "
                "VALUES (:t, 1, true, 'дружелюбный', CAST(:r AS jsonb))"
            ),
            {"t": tenant_id, "r": json.dumps(rules)},
        )
    return await make_conversation(engine, tenant_id)


def step(trace: list[dict[str, Any]], node: str) -> dict[str, Any]:
    return next(entry for entry in trace if entry["node"] == node)


def test_shop_terms_picks_rules_by_topic() -> None:
    assert [t["source"] for t in shop_terms(RULES, "Сколько стоит доставка?")] == ["rule:delivery"]
    assert [t["source"] for t in shop_terms(RULES, "Kaspi-мен төлеуге бола ма?")] == [
        "rule:payment"
    ]
    both = shop_terms(RULES, "привезёте сегодня? оплата картой")
    assert [t["source"] for t in both] == ["rule:delivery", "rule:payment"]
    assert both[0]["type"] == "kb"
    assert both[0]["text"] == RULES["delivery"]


def test_shop_terms_skips_empty_and_foreign_topics() -> None:
    assert shop_terms(RULES, "Есть скидки?") == []
    assert shop_terms(RULES, "Можно вернуть букет?") == []
    assert shop_terms(RULES, "Сколько стоят розы?") == []
    assert shop_terms({}, "Сколько стоит доставка?") == []


async def test_rule_from_profile_answers_without_knowledge_base(owner_engine: AsyncEngine) -> None:
    tenant_id, conversation_id = await shop(owner_engine, RULES)
    asked = Understanding(lang="ru", intent="policy", complexity="low", kb_query="доставка")
    llm = FakeLLM([asked, "Доставка по Алматы 2 000 ₸, от 30 000 ₸ бесплатно."])
    agent, _ = await make_agent(llm)
    result = await agent.run(
        tenant_id=tenant_id, conversation_id=conversation_id, text="Сколько стоит доставка?"
    )

    assert result.reply == "Доставка по Алматы 2 000 ₸, от 30 000 ₸ бесплатно."
    assert step(result.trace, "understand")["terms"] == ["rule:delivery"]
    assert "fallback" not in nodes(result.trace)
    assert step(result.trace, "meter")["unanswered"] is False
    data = llm.calls[-1].messages[-1].text
    assert RULES["delivery"] in data
    assert NO_ANSWER not in data


async def test_question_outside_shop_rules_is_still_unanswered(owner_engine: AsyncEngine) -> None:
    tenant_id, conversation_id = await shop(owner_engine, RULES)
    asked = Understanding(lang="ru", intent="policy", complexity="low", kb_query="возврат")
    llm = FakeLLM([asked, "Уточню у менеджера и вернусь с ответом."])
    agent, _ = await make_agent(llm)
    result = await agent.run(
        tenant_id=tenant_id, conversation_id=conversation_id, text="Можно вернуть букет?"
    )

    assert step(result.trace, "understand")["terms"] == []
    assert NO_ANSWER in llm.calls[-1].messages[-1].text
    assert step(result.trace, "meter")["unanswered"] is True


async def test_price_outside_rule_is_rejected(owner_engine: AsyncEngine) -> None:
    tenant_id, conversation_id = await shop(owner_engine, RULES)
    asked = Understanding(lang="ru", intent="policy", complexity="low", kb_query="доставка")
    llm = FakeLLM([asked, "Доставка стоит 1 500 ₸.", "Доставка стоит 1 000 ₸."])
    agent, _ = await make_agent(llm)
    result = await agent.run(
        tenant_id=tenant_id, conversation_id=conversation_id, text="Сколько стоит доставка?"
    )

    assert "fallback" in nodes(result.trace)
    assert "1 500" not in (result.reply or "")
