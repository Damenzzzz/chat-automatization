import uuid
from decimal import Decimal
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest

from app.agent.evaluation import judge, render, summarize
from app.agent.runtime import Agent, TurnResult
from scripts import eval_agent

CONTEXT = [
    {"type": "product", "id": "p1", "sku": "PN-001", "name": "Букет из 15 розовых пионов"},
    {"type": "kb", "id": "k1", "source": "delivery"},
]


def turn(**extra: Any) -> dict[str, Any]:
    return {
        "reply": "Букет из 15 розовых пионов стоит 32 000 ₸",
        "intent": "product",
        "lang": "ru",
        "human_mode": False,
        "context": CONTEXT,
        "trace": [{"node": "guard_out", "ok": True}, {"node": "meter", "unanswered": False}],
        **extra,
    }


def test_judge_passes_matching_turn() -> None:
    expect = {
        "intent": "product",
        "skus_any": ["PN-001"],
        "kb_any": ["delivery"],
        "reply_has": ["32 000"],
        "handoff": False,
        "unanswered": False,
    }
    checks = judge(expect, "ru", turn())
    assert checks == dict.fromkeys(
        ("intent", "lang", "products", "kb", "reply", "handoff", "unanswered", "clean"), True
    )


def test_judge_catches_failures() -> None:
    trace = [
        {"node": "guard_out", "ok": False},
        {"node": "guard_out", "ok": True},
        {"node": "meter", "unanswered": True},
    ]
    checks = judge(
        {"intent": "policy", "skus_any": ["RS-101"], "unanswered": False},
        "kk",
        turn(trace=trace),
    )
    assert checks == {
        "intent": False,
        "lang": False,
        "products": False,
        "unanswered": False,
        "clean": False,
    }
    assert "lang" not in judge({}, "mixed", turn())


def test_summary_and_report() -> None:
    rows = [
        {"id": 1, "lang": "ru", "turns": ["a"], "checks": {"intent": True, "clean": True}},
        {
            "id": 2,
            "lang": "kk",
            "turns": ["b"],
            "checks": {"intent": False, "clean": True},
            "reply": "ответ",
            "fallback": True,
            "latency_ms": [1000.0, 3000.0],
        },
    ]
    summary = summarize(rows)
    assert summary["passed"] == 0.5
    assert summary["checks"]["intent"] == {"n": 2, "rate": 0.5}
    assert summary["fallbacks"] == 0.5
    assert summary["latency_p50"] == 2000.0
    report = render("2026-11-26", {"ответ": "m"}, summary, rows)
    assert "пройдено целиком: 50%" in report
    assert "- 2. [kk] «b» — намерение." in report


async def test_report_counts_all_turns_from_llm_traces(monkeypatch: pytest.MonkeyPatch) -> None:
    traces: list[dict[str, Any]] = [
        {
            "llm_calls": [
                {
                    "node": "understand",
                    "tokens_in": 100,
                    "cached_tokens": 20,
                    "tokens_out": 15,
                    "thought_tokens": 5,
                    "cost_usd": "0.000045",
                },
                {
                    "node": "respond",
                    "tokens_in": 200,
                    "cached_tokens": 80,
                    "tokens_out": 40,
                    "thought_tokens": 10,
                    "cost_usd": "0.000160",
                },
                {
                    "node": "respond",
                    "tokens_in": 210,
                    "cached_tokens": 75,
                    "tokens_out": 25,
                    "cost_usd": "0.000130",
                },
            ]
        },
        {
            "llm_calls": [
                {
                    "node": "respond",
                    "tokens_in": 120,
                    "cached_tokens": 20,
                    "tokens_out": 18,
                    "thought_tokens": 3,
                    "cost_usd": "0.000075",
                }
            ]
        },
        {"llm_calls": []},
    ]
    agent = Mock(spec=Agent)
    agent.run = AsyncMock(
        side_effect=[
            TurnResult("Ответ", False, "smalltalk", "ru", usage=trace["llm_calls"])
            for trace in traces
        ]
    )
    agent.graph = SimpleNamespace(aget_state=AsyncMock(return_value=SimpleNamespace(values={})))
    monkeypatch.setattr(eval_agent, "sandbox_conversation", AsyncMock(return_value=uuid.uuid4()))
    rows = [
        await eval_agent.run_scenario(agent, {"id": 1, "lang": "ru", "turns": ["a", "b"]}, "test"),
        await eval_agent.run_scenario(agent, {"id": 2, "lang": "ru", "turns": ["c"]}, "test"),
    ]

    summary = summarize(rows)
    assert rows[0]["turn_traces"] == traces[:2]
    assert rows[0]["llm_usage"] == {
        "calls_by_node": {"understand": 1, "respond": 3},
        "tokens_in": 630,
        "cached_tokens": 195,
        "tokens_out": 98,
        "thought_tokens": 18,
        "cost_usd": Decimal("0.000410"),
        "turn_cost_p50_usd": Decimal("0.000205"),
        "unpriced_calls": 0,
    }
    assert summary["llm_usage"]["turn_cost_p50_usd"] == Decimal("0.000075")
    assert summary["llm_usage"]["cost_usd"] == Decimal("0.000410")
    report = render("2026-11-26", {"ответ": "m"}, summary, rows)
    assert "медиана 0.000075, сумма по всем ходам 0.000410" in report
    assert "| 1 | respond × 3, understand × 1 | 630 | 195 | 98 | 18 | 0.000410 |" in report
    assert "| 2 | 0 | 0 | 0 | 0 | 0 | 0 |" in report
    assert "| Итого | respond × 3, understand × 1 | 630 | 195 | 98 | 18 | 0.000410 |" in report


def test_translated_name_counts_by_price() -> None:
    context = [
        {
            "type": "product",
            "id": "t",
            "sku": "TL-202",
            "name": "Букет из 51 тюльпана",
            "price": 23000,
        }
    ]
    kk = turn(reply="51 қызғалдақтан тұратын шоқ 23 000 ₸ тұрады.", context=context, lang="kk")
    assert judge({"skus_any": ["TL-202"]}, "kk", kk)["products"]
    other = turn(reply="Шоқ 25 000 ₸ тұрады.", context=context, lang="kk")
    assert not judge({"skus_any": ["TL-202"]}, "kk", other)["products"]
