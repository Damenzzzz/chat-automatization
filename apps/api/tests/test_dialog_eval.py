import json
from decimal import Decimal
from pathlib import Path
from typing import Any

from app.agent.dialog_eval import (
    false_handoff,
    judge_turn,
    kk_share,
    render,
    render_table,
    summarize,
    turn_stats,
)

DIALOGS = Path(__file__).parents[1] / "eval" / "dialogs"


def turn(reply: str | None, *, human_mode: bool = False, trace: Any = ()) -> dict[str, Any]:
    return {"reply": reply, "human_mode": human_mode, "trace": list(trace)}


def test_prices_are_read_as_numbers() -> None:
    checks = judge_turn({"prices": [27000], "prices_any": [9500, 8000]}, turn("27 000 ₸ и 8000 тг"))
    assert checks == {"answered": True, "prices": True, "handoff": True}
    assert not judge_turn({"prices": [27000]}, turn("около 27 500 ₸"))["prices"]
    assert not judge_turn({"prices_any": [9500]}, turn("27 000 ₸"))["prices"]


def test_reply_language_is_judged_by_kazakh_words() -> None:
    kazakh = "Иә, қымыз бар, 1 литрі 1 800 ₸. Барлық ет өнімдеріміз халал."
    russian = "Да, «Қымыз 1 л» есть в наличии, стоит 1 800 ₸ за бутылку."
    assert kk_share(kazakh) > 0.5 > kk_share(russian)
    assert judge_turn({"lang": "kk"}, turn(kazakh))["lang"]
    assert not judge_turn({"lang": "kk"}, turn(russian))["lang"]
    assert judge_turn({"lang": "ru"}, turn(russian))["lang"]
    assert not judge_turn({"lang": "ru"}, turn(kazakh))["lang"]


def test_text_length_and_tool_checks() -> None:
    trace = [{"node": "tools", "calls": [{"name": "find_slots", "ok": True}]}]
    expect = {"has": [r"\d{1,2}:\d{2}"], "not": ["занято"], "max_len": 40, "tools": ["find_slots"]}
    assert all(judge_turn(expect, turn("Свободно завтра в 10:00", trace=trace)).values())
    failed = judge_turn(expect, turn("Завтра всё занято, могу предложить другое время позже"))
    assert failed == {
        "answered": True,
        "has": False,
        "not": False,
        "short": False,
        "tools": False,
        "handoff": True,
    }


def test_failed_tool_call_does_not_count() -> None:
    trace = [{"node": "tools", "calls": [{"name": "create_lead", "ok": False}]}]
    assert not judge_turn({"tools": ["create_lead"]}, turn("Готово", trace=trace))["tools"]


def test_handoff_is_an_error_unless_expected() -> None:
    gone = turn("Уточню у менеджера", human_mode=True)
    assert not judge_turn({}, gone)["handoff"]
    assert false_handoff({}, gone)
    assert judge_turn({"handoff": True}, gone)["handoff"]
    assert not false_handoff({"handoff": True}, gone)
    assert "handoff" not in judge_turn({"handoff": "any"}, gone)
    assert not false_handoff({"handoff": "any"}, gone)
    assert not judge_turn({"handoff": True}, turn("Цена 5 000 ₸"))["handoff"]


def test_silent_bot_is_not_an_answer() -> None:
    assert not judge_turn({}, turn(None))["answered"]


def test_turn_stats_count_retries_and_cost() -> None:
    trace = [
        {"node": "tools", "hop": 1, "calls": []},
        {"node": "guard_out", "ok": False, "errors": ["сумма «5 ₸»"]},
        {"node": "guard_out", "ok": True, "errors": []},
        {"node": "meter", "unanswered": True},
    ]
    usage: list[dict[str, Any]] = [
        {"node": "understand", "cost_usd": "0.000100", "latency_ms": 400, "tokens_in": 10},
        {"node": "respond", "cost_usd": "0.000300", "latency_ms": 900, "tokens_out": 7},
        {"node": "respond", "cost_usd": None, "latency_ms": 800},
    ]
    stats = turn_stats(trace, usage)
    assert stats["llm_calls"] == 3
    assert stats["calls_by_node"] == {"understand": 1, "respond": 2}
    assert stats["guard_retries"] == 1
    assert stats["guard_errors"] == ["сумма «5 ₸»"]
    assert stats["tool_hops"] == 1
    assert stats["unanswered"] and not stats["fallback"]
    assert stats["cost_usd"] == Decimal("0.000400")
    assert stats["llm_ms"] == 2100


def row(ok: bool, *, handed: bool = False, expect_handoff: Any = False, **stats: Any) -> Any:
    base = turn_stats([], [{"node": "respond", "cost_usd": "0.001", "latency_ms": 1000}])
    return {
        "dialog": "d",
        "turn": 1,
        "say": "вопрос",
        "reply": "ответ",
        "shop": "flowers",
        "tags": ["цена"],
        "checks": {"answered": True, "prices": ok},
        "expect_handoff": expect_handoff,
        "false_handoff": handed,
        "stats": {**base, **stats},
        "latency_ms": 2000.0,
    }


def test_summary_counts_false_handoffs_only_where_bot_should_answer() -> None:
    rows = [
        row(True),
        row(False, handed=True, guard_retries=2, fallback=True),
        row(True, expect_handoff=True),
        row(True, expect_handoff="any"),
    ]
    summary = summarize(rows)
    assert summary["turns"] == 4
    assert summary["correct"] == 0.75
    assert summary["false_handoff"] == 0.5
    assert summary["guard_retry_turns"] == 0.25
    assert summary["guard_retries"] == 2
    assert summary["fallbacks"] == 1
    assert summary["llm_calls_per_turn"] == 1
    assert summary["cost_per_turn_usd"] == Decimal("0.001")
    assert summary["by_shop"]["flowers"] == {"n": 4, "rate": 0.75}
    assert summary["by_tag"]["цена"]["n"] == 4


def test_report_survives_json_round_trip() -> None:
    rows = [row(True), row(False, guard_errors=["сумма «5 ₸»"])]
    summary = summarize(rows)
    report = render("проверка", {"ответ": "model"}, summary, rows)
    assert "Верных ответов | 50%" in report
    assert "d #1 «вопрос» — цена из каталога в ответе." in report
    assert "сумма «5 ₸»" in report
    stored = json.loads(json.dumps(summary, default=str))
    table = render_table([("до", stored), ("после", summary)])
    assert "| Показатель | до | после |" in table
    assert "| Цена реплики, USD (среднее) | 0.001000 | 0.001000 |" in table
    assert "| Задержка, с (медиана) | 2.0 | 2.0 |" in table


def test_dialog_set_refers_to_known_shops_and_checks() -> None:
    shops = json.loads((DIALOGS / "shops.json").read_text(encoding="utf-8"))
    dialogs = json.loads((DIALOGS / "dialogs.json").read_text(encoding="utf-8"))
    keys = {shop["key"] for shop in shops}
    known = {"lang", "prices", "prices_any", "has", "not", "max_len", "tools", "handoff"}
    assert len({d["id"] for d in dialogs}) == len(dialogs)
    assert {d["shop"] for d in dialogs} == keys
    for dialog in dialogs:
        for step in dialog["turns"]:
            expect = step.get("expect", {})
            assert set(expect) <= known, dialog["id"]
            for pattern in [*expect.get("has", []), *expect.get("not", [])]:
                judge_turn({"has": [pattern]}, turn("текст"))
