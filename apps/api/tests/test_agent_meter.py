import uuid
from decimal import Decimal
from typing import Any

import pytest
from google.genai import types as gt
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.understand import Understanding
from app.billing.pricing import load_pricing, reply_price_kzt
from app.core.config import get_settings
from app.db.session import tenant_session
from app.llm import LLMResponse, Usage, cost_usd
from app.llm.fake import FakeLLM
from app.models import LedgerEntry
from tests.agent_helpers import make_agent, make_conversation
from tests.fake_ml import make_shop
from tests.test_agent_repeat import Sent
from tests.test_llm_gemini import FakeModels, _llm, _response


async def _messages(engine: AsyncEngine, conversation_id: uuid.UUID) -> list[dict[str, Any]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT role, content, model, tokens_in, tokens_out, cached_tokens, cost_usd,"
                " latency_ms, trace FROM messages WHERE conversation_id = :c ORDER BY created_at"
            ),
            {"c": conversation_id},
        )
        return [dict(r._mapping) for r in rows]


async def _unanswered(engine: AsyncEngine, tenant_id: uuid.UUID) -> list[tuple[str, str]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT question, answer FROM unanswered WHERE tenant_id = :t"), {"t": tenant_id}
        )
        return [(r.question, r.answer) for r in rows]


def understood(intent: str) -> Understanding:
    return Understanding(lang="ru", intent=intent, complexity="low")


async def test_turn_writes_usage_cost_and_trace(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(
        owner_engine, [{"sku": "PN-001", "name": "Розовые пионы", "price": 32000, "stock": 6}]
    )
    _, conversation_id = await make_conversation(owner_engine, tenant_id)
    reply = LLMResponse(
        model="gemini-3.5-flash-lite", text="Пионы — 32 000 ₸.", usage=Usage(4000, 200, 3000, 50)
    )
    agent, _ = await make_agent(FakeLLM([understood("product"), reply]))
    await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text="пионы есть?")

    customer, bot = await _messages(owner_engine, conversation_id)
    assert customer["role"] == "customer"
    assert customer["content"] == "пионы есть?"
    assert bot["role"] == "bot"
    assert bot["content"] == "Пионы — 32 000 ₸."
    assert bot["model"] == "gemini-3.5-flash-lite"
    assert (bot["tokens_in"], bot["tokens_out"], bot["cached_tokens"]) == (4100, 210, 3000)
    assert isinstance(bot["cost_usd"], Decimal) and bot["cost_usd"] > 0
    assert bot["latency_ms"] >= 0
    trace = bot["trace"]
    assert trace["intent"] == "product"
    assert [c["node"] for c in trace["llm_calls"]] == ["understand", "respond"]
    assert trace["llm_calls"][0]["model"] == "gemini-3.1-flash-lite"
    assert [c["thought_tokens"] for c in trace["llm_calls"]] == [0, 50]
    assert trace["llm_calls"][1]["cost_usd"] == "0.000890"
    steps = {s["node"]: s for s in trace["steps"]}
    assert "PN-001" in steps["retrieve"]["found"]
    assert steps["guard_out"]["amounts"] == [32000]
    assert await _unanswered(owner_engine, tenant_id) == []


async def test_nothing_found_goes_to_unanswered(owner_engine: AsyncEngine) -> None:
    tenant_id, conversation_id = await make_conversation(owner_engine)
    agent, _ = await make_agent(FakeLLM([understood("policy"), "Уточню у менеджера."]))
    await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text="есть рассрочка?")
    assert await _unanswered(owner_engine, tenant_id) == [
        ("есть рассрочка?", "Уточню у менеджера.")
    ]


async def test_smalltalk_is_not_unanswered(owner_engine: AsyncEngine) -> None:
    tenant_id, conversation_id = await make_conversation(owner_engine)
    agent, _ = await make_agent(FakeLLM(["Здравствуйте!"]))
    await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text="привет")
    assert await _unanswered(owner_engine, tenant_id) == []


async def test_human_mode_saves_only_customer_message(owner_engine: AsyncEngine) -> None:
    tenant_id, conversation_id = await make_conversation(owner_engine, mode="human")
    agent, _ = await make_agent(FakeLLM([]))
    await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text="алло")
    assert [m["role"] for m in await _messages(owner_engine, conversation_id)] == ["customer"]


@pytest.mark.parametrize("router_invalid", [False, True], ids=["guard-retry", "router-schema"])
async def test_turn_charges_all_model_calls(
    owner_engine: AsyncEngine, router_invalid: bool
) -> None:
    tenant_id, conversation_id = await make_conversation(owner_engine)
    routed = "не JSON" if router_invalid else understood("smalltalk").model_dump_json()
    models = FakeModels(
        _response(gt.Part(text=routed), prompt=16_000, out=400, cached=0),
        _response(gt.Part(text="Это стоит 99 999 ₸."), prompt=8_000, out=300, cached=0),
        _response(gt.Part(text="Здравствуйте!"), prompt=12_000, out=200, cached=0),
    )
    llm, _ = _llm(models)
    channel = Sent()
    agent, _ = await make_agent(llm, channels=channel)
    turn = await agent.run(
        tenant_id=tenant_id,
        conversation_id=conversation_id,
        text="как дела",
        channel_id=uuid.uuid4(),
        customer_external_id="customer",
        external_id="message",
    )

    assert len(models.calls) == 3
    assert channel.texts == ["Здравствуйте!"]
    assert next(step for step in turn.trace if step["node"] == "understand")["source"] == (
        "heuristic" if router_invalid else "llm"
    )
    assert [call["node"] for call in turn.usage] == ["understand", "respond", "respond"]
    settings = get_settings()
    expected_cost = (
        cost_usd(settings.llm_model_router, Usage(16_000, 405))
        + cost_usd(settings.llm_model_reply, Usage(8_000, 305))
        + cost_usd(settings.llm_model_reply, Usage(12_000, 205))
    )
    _, bot = await _messages(owner_engine, conversation_id)
    assert bot["tokens_in"] == 36_000
    assert bot["tokens_out"] == 915
    assert bot["cost_usd"] == expected_cost.quantize(Decimal("0.000001"))
    async with tenant_session(tenant_id) as session:
        pricing = await load_pricing(session)
        entry = await session.scalar(select(LedgerEntry).where(LedgerEntry.type == "charge"))
        assert entry is not None
        assert entry.amount_kzt == -reply_price_kzt(expected_cost, pricing)
        assert entry.cost_usd == bot["cost_usd"]
