import csv
import json
import uuid
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent import prompt
from app.agent.evaluation import judge
from app.agent.understand import Understanding
from app.channels.outbound import Outbound
from app.llm import LLMResponse, ToolCall
from app.llm.fake import FakeCall, FakeLLM, Step
from tests.agent_helpers import make_agent, make_conversation
from tests.channel_helpers import RecordingAdapter, make_channel
from tests.fake_ml import FakeML, make_shop

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
BUYER = "\n\nСообщение покупателя:\n"
PARTS = (
    "system",
    "tools",
    "history",
    "past_tools",
    "buyer",
    "context",
    "current_tools",
)


def payload(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def input_size(call: FakeCall) -> Counter[str]:
    size: Counter[str] = Counter(
        tools=len(
            payload(
                [
                    {"name": t.name, "description": t.description, "parameters": t.parameters}
                    for t in call.tools
                ]
            )
        )
        if call.tools
        else 0
    )
    current = False
    for message in call.messages:
        if message.role == "system":
            size["system"] += len(message.text)
        elif message.role == "user" and message.text.startswith("[Данные для ответа]"):
            context, buyer = message.text.split(BUYER, 1)
            size["context"] += len(context) + len(BUYER)
            size["buyer"] += len(buyer)
            current = True
        elif message.role == "tool" or message.tool_calls:
            part = "current_tools" if current else "past_tools"
            if message.role == "tool":
                size[part] += len(payload({message.tool_name: json.loads(message.text)}))
            else:
                size[part] += len(message.text) + sum(
                    len(payload({c.name: c.args})) for c in message.tool_calls
                )
        else:
            size["history"] += len(message.text)
    return size


def ask(intent: str, *, lang: str = "ru", follow_up: bool = False) -> Understanding:
    return Understanding(lang=lang, intent=intent, complexity="low", follow_up=follow_up)


def lookup(name: str, **args: str) -> Callable[[FakeCall], LLMResponse]:
    def respond(call: FakeCall) -> LLMResponse:
        return LLMResponse(
            model=call.model, tool_calls=[ToolCall(name, args, signature=b"fixture")]
        )

    return respond


@dataclass(frozen=True)
class Turn:
    text: str
    steps: tuple[Step, ...]
    expect: dict[str, Any]
    lang: str = "ru"


LONG = (
    Turn("Есть пионы?", (ask("product"), "Есть PN-001 за 32 000 ₸."), {"skus_any": ["PN-001"]}),
    Turn("Покажите красные розы", (ask("product"), "Есть RS-101."), {"skus_any": ["RS-101"]}),
    Turn(
        "Можно посмотреть все пионы?",
        (
            ask("product"),
            lookup("search_products", query="пионы"),
            "Посмотрите PN-001 и PN-002.",
        ),
        {"skus_any": ["PN-002"]},
    ),
    Turn(
        "Расскажите про PN-001",
        (
            ask("smalltalk", follow_up=True),
            lookup("get_product", sku="PN-001"),
            "Это розовые пионы сорта Sarah Bernhardt.",
        ),
        {"reply_has": ["Sarah Bernhardt"]},
    ),
    Turn("А белые пионы PN-002?", (ask("product"), "Посмотрите PN-002."), {"skus_any": ["PN-002"]}),
    Turn(
        "Можно посмотреть все розы?",
        (
            ask("product"),
            lookup("search_products", query="розы"),
            "Посмотрите RS-101 и RS-102.",
        ),
        {"skus_any": ["RS-102"]},
    ),
    Turn(
        "А сколько стоит первый букет роз?",
        (
            ask("smalltalk", follow_up=True),
            "RS-101 стоит 24 000 ₸.",
        ),
        {"skus_any": ["RS-101"], "unanswered": False},
    ),
    Turn(
        "А как работает доставка?",
        (
            ask("policy"),
            "Доставляем ежедневно с 9:00 до 22:00.",
        ),
        {"kb_any": ["delivery"]},
    ),
    Turn(
        "Снова покажите пионы",
        (
            ask("product"),
            lookup("search_products", query="пионы"),
            "Есть PN-001 и PN-002.",
        ),
        {"skus_any": ["PN-001", "PN-002"]},
    ),
    Turn(
        "А есть коробки с пионами?",
        (
            ask("product"),
            lookup("get_product", sku="PN-005"),
            "Есть PN-005 в шляпной коробке.",
        ),
        {"skus_any": ["PN-005"]},
    ),
    Turn(
        "Сколько осталось в коробке?",
        (
            ask("smalltalk", follow_up=True),
            "PN-005 в наличии 2 шт.",
        ),
        {"skus_any": ["PN-005"], "reply_has": ["2 шт."]},
    ),
    Turn("Спасибо!", ("Обращайтесь!",), {"intent": "smalltalk"}),
)

SCENARIOS = {
    "short": (LONG[0],),
    "long": LONG,
    "voice": (
        Turn(
            "",
            (ask("product", lang="kk"), "PN-002 шоқгүлі бар."),
            {
                "intent": "product",
                "skus_any": ["PN-002"],
            },
            "kk",
        ),
    ),
    "mixed": (
        Turn(
            "Пионы бар ма розовые?",
            (ask("product", lang="mixed"), "PN-001 бар."),
            {
                "intent": "product",
                "skus_any": ["PN-001"],
            },
            "mixed",
        ),
    ),
    "kb": (LONG[7],),
    "lookup": (LONG[3],),
    "greeting": (
        Turn("Здравствуйте!", ("Здравствуйте!",), {"intent": "smalltalk", "handoff": False}),
    ),
}


class BenchmarkML(FakeML):
    async def rerank(self, query: str, documents: list[str]) -> list[float]:
        scores = await super().rerank(query, documents)
        tie_break = {doc: i for i, doc in enumerate(sorted(set(documents)), 1)}
        return [
            score + tie_break[doc] / 100_000 for doc, score in zip(documents, scores, strict=True)
        ]


@pytest.fixture
async def catalog(owner_engine: AsyncEngine) -> uuid.UUID:
    with (FIXTURES / "pion_products.csv").open(encoding="utf-8", newline="") as file:
        products = [
            {**row, "price": int(row["price"]), "stock": int(row["stock"])}
            for row in csv.DictReader(file)
            if row["sku"].startswith(("PN-", "RS-"))
        ]
    kb = json.loads((FIXTURES / "pion_kb.json").read_text(encoding="utf-8"))
    tenant = await make_shop(owner_engine, products, kb)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE products SET attributes = CAST(:attributes AS jsonb),"
                " category = CASE WHEN sku = 'PN-001' THEN NULL ELSE category END"
                " WHERE tenant_id = :tenant AND category = 'Пионы'"
            ),
            {
                "tenant": tenant,
                "attributes": payload(
                    {
                        "упаковка": "крафт, атласная лента и защитный транспортировочный пакет",
                        "уход": "Подрежьте стебли и ежедневно меняйте воду в вазе.",
                    }
                ),
            },
        )
    return tenant


@pytest.mark.parametrize("scenario", SCENARIOS)
async def test_reply_input(
    owner_engine: AsyncEngine, catalog: uuid.UUID, monkeypatch: pytest.MonkeyPatch, scenario: str
) -> None:
    monkeypatch.setattr(prompt, "local_time", lambda: "вторник, 10.11.2026 23:41")
    _, conversation = await make_conversation(owner_engine, catalog)
    turns = SCENARIOS[scenario]
    llm = FakeLLM([step for turn in turns for step in turn.steps])
    ml = BenchmarkML(transcript="Ақ пиондар бар ма?")
    agent, _ = await make_agent(llm, ml, Outbound({"telegram": RecordingAdapter()}))
    voice = scenario == "voice"
    channel = await make_channel(owner_engine, catalog) if voice else None
    total: Counter[str] = Counter()
    reply_calls = 0
    checks_passed = 0
    for index, turn in enumerate(turns, 1):
        start = len(llm.calls)
        result = await agent.run(
            tenant_id=catalog,
            conversation_id=conversation,
            text=turn.text,
            channel_id=channel,
            customer_external_id="voice-fixture" if voice else None,
            media=[{"kind": "audio", "file_id": "voice", "mime_type": "audio/ogg"}]
            if voice
            else [],
            sandbox=True,
        )
        snapshot = await agent.graph.aget_state({"configurable": {"thread_id": str(conversation)}})
        checks = judge(
            turn.expect,
            turn.lang,
            {
                "reply": result.reply,
                "intent": result.intent,
                "lang": result.lang,
                "human_mode": result.human_mode,
                "context": snapshot.values["context"],
                "trace": result.trace,
            },
        )
        assert all(checks.values()), (index, checks)
        checks_passed += len(checks)
        for call in llm.calls[start:]:
            if call.response_schema is None:
                reply_calls += 1
                total.update(input_size(call))
    assert not llm.script
    assert reply_calls >= len(turns)
    if voice:
        assert ml.transcribed
    sizes = {part: total[part] for part in PARTS}
    print(f"reply-input {scenario} {reply_calls} {checks_passed} {payload(sizes)}")
