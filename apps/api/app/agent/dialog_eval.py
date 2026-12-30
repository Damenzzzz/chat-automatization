"""Проверки и сводка диалогового замера (scripts/eval_dialogs.py)."""

import re
import statistics
from collections import Counter
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from app.agent.guard import numbers
from app.search.lang import KK_LETTERS, KK_WORDS, WORD

KK_SHARE = 0.3
CHECK_NAMES = {
    "answered": "бот ответил",
    "lang": "язык ответа",
    "prices": "цена из каталога в ответе",
    "has": "нужный факт в ответе",
    "not": "в ответе нет лишнего",
    "short": "ответ не длиннее заданного",
    "tools": "вызван нужный инструмент",
    "handoff": "передача менеджеру",
}


def kk_share(text: str) -> float:
    words = [w.lower() for w in WORD.findall(text)]
    if not words:
        return 0.0
    return sum(bool(KK_LETTERS & set(w)) or w in KK_WORDS for w in words) / len(words)


def _found(pattern: str, reply: str) -> bool:
    return bool(re.search(pattern, reply, re.IGNORECASE))


def called_tools(trace: Sequence[dict[str, Any]]) -> set[str]:
    return {
        call["name"]
        for step in trace
        if step.get("node") == "tools"
        for call in step.get("calls", [])
        if call.get("ok")
    }


def judge_turn(expect: dict[str, Any], turn: dict[str, Any]) -> dict[str, bool]:
    """turn: reply, human_mode, trace. Передача менеджеру по умолчанию — ошибка."""
    reply = (turn.get("reply") or "").replace("\u00a0", " ").replace("\u202f", " ")
    said = numbers(reply)
    checks = {"answered": bool(reply.strip())}
    if expect.get("lang") == "kk":
        checks["lang"] = kk_share(reply) >= KK_SHARE
    elif expect.get("lang") == "ru":
        checks["lang"] = bool(reply.strip()) and kk_share(reply) < KK_SHARE
    if "prices" in expect or "prices_any" in expect:
        checks["prices"] = set(expect.get("prices", [])) <= said and (
            "prices_any" not in expect or bool(set(expect["prices_any"]) & said)
        )
    if "has" in expect:
        checks["has"] = all(_found(pattern, reply) for pattern in expect["has"])
    if "not" in expect:
        checks["not"] = not any(_found(pattern, reply) for pattern in expect["not"])
    if "max_len" in expect:
        checks["short"] = len(reply) <= expect["max_len"]
    if "tools" in expect:
        checks["tools"] = set(expect["tools"]) <= called_tools(turn.get("trace", []))
    wanted = expect.get("handoff", False)
    if wanted != "any":
        checks["handoff"] = bool(turn.get("human_mode")) == wanted
    return checks


def false_handoff(expect: dict[str, Any], turn: dict[str, Any]) -> bool:
    return expect.get("handoff", False) is False and bool(turn.get("human_mode"))


def turn_stats(trace: Sequence[dict[str, Any]], usage: Sequence[dict[str, Any]]) -> dict[str, Any]:
    guards = [step for step in trace if step.get("node") == "guard_out"]
    cost = sum((Decimal(call["cost_usd"]) for call in usage if call.get("cost_usd")), Decimal(0))
    return {
        "llm_calls": len(usage),
        "calls_by_node": dict(Counter(call["node"] for call in usage)),
        "guard_retries": sum(1 for step in guards if not step.get("ok")),
        "guard_errors": [error for step in guards for error in step.get("errors", [])],
        "fallback": any(step.get("node") == "fallback" for step in trace),
        "tool_hops": sum(1 for step in trace if step.get("node") == "tools"),
        "unanswered": any(step.get("unanswered") for step in trace if step.get("node") == "meter"),
        "cost_usd": cost,
        "llm_ms": sum(call.get("latency_ms", 0) for call in usage),
        "tokens_in": sum(call.get("tokens_in", 0) for call in usage),
        "tokens_out": sum(call.get("tokens_out", 0) for call in usage),
    }


def _rate(values: Sequence[bool]) -> float:
    return sum(values) / len(values) if values else 0.0


def _percentile(values: Sequence[float], share: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, round(share * (len(ordered) - 1)))]


def summarize(rows: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """rows — реплики: shop, tags, checks, false_handoff, expect_handoff, stats, latency_ms."""
    correct = [all(r["checks"].values()) for r in rows]
    guarded = [r for r in rows if r["expect_handoff"] is False]
    calls: Counter[str] = Counter()
    for r in rows:
        calls.update(r["stats"]["calls_by_node"])
    costs = [Decimal(r["stats"]["cost_usd"]) for r in rows]
    by_check: dict[str, dict[str, float]] = {}
    for name in CHECK_NAMES:
        values = [r["checks"][name] for r in rows if name in r["checks"]]
        if values:
            by_check[name] = {"n": len(values), "rate": _rate(values)}
    groups: dict[str, dict[str, list[bool]]] = {"shop": {}, "tag": {}}
    for r, ok in zip(rows, correct, strict=True):
        groups["shop"].setdefault(r["shop"], []).append(ok)
        for tag in r.get("tags", []):
            groups["tag"].setdefault(tag, []).append(ok)
    total = len(rows) or 1
    return {
        "turns": len(rows),
        "correct": _rate(correct),
        "false_handoff": _rate([r["false_handoff"] for r in guarded]),
        "false_handoffs": sum(r["false_handoff"] for r in guarded),
        "guard_retry_turns": _rate([r["stats"]["guard_retries"] > 0 for r in rows]),
        "guard_retries": sum(r["stats"]["guard_retries"] for r in rows),
        "fallbacks": sum(r["stats"]["fallback"] for r in rows),
        "unanswered": sum(r["stats"]["unanswered"] for r in rows),
        "llm_calls": sum(calls.values()),
        "llm_calls_per_turn": sum(calls.values()) / total,
        "calls_by_node": dict(calls),
        "tool_hops": sum(r["stats"]["tool_hops"] for r in rows),
        "cost_usd": sum(costs, Decimal(0)),
        "cost_per_turn_usd": sum(costs, Decimal(0)) / total,
        "cost_p50_usd": statistics.median(costs) if costs else Decimal(0),
        "latency_p50_ms": _percentile([r["latency_ms"] for r in rows], 0.5),
        "latency_p90_ms": _percentile([r["latency_ms"] for r in rows], 0.9),
        "llm_p50_ms": _percentile([r["stats"]["llm_ms"] for r in rows], 0.5),
        "checks": by_check,
        "by_shop": {k: {"n": len(v), "rate": _rate(v)} for k, v in groups["shop"].items()},
        "by_tag": {k: {"n": len(v), "rate": _rate(v)} for k, v in groups["tag"].items()},
    }


METRICS = (
    ("Верных ответов", "correct", "{:.0%}"),
    ("Ложных передач менеджеру", "false_handoff", "{:.0%}"),
    ("Реплик с повтором после проверки", "guard_retry_turns", "{:.0%}"),
    ("Ответ заменён шаблоном", "fallbacks", "{}"),
    ("Отметок «не знал ответа»", "unanswered", "{}"),
    ("Обращений к модели на реплику", "llm_calls_per_turn", "{:.2f}"),
    ("Вызовов инструментов", "tool_hops", "{}"),
    ("Цена реплики, USD (среднее)", "cost_per_turn_usd", "{:.6f}"),
    ("Цена реплики, USD (медиана)", "cost_p50_usd", "{:.6f}"),
    ("Задержка, с (медиана)", "latency_p50_ms", "{:.1f}"),
    ("Задержка, с (90 %)", "latency_p90_ms", "{:.1f}"),
    ("Из неё модель, с (медиана)", "llm_p50_ms", "{:.1f}"),
)


def _cell(summary: dict[str, Any], key: str, fmt: str) -> str:
    value = summary[key]
    if key.endswith("_ms"):
        value = float(value) / 1000
    return fmt.format(float(value) if isinstance(value, Decimal | str) else value)


def render_table(runs: Sequence[tuple[str, dict[str, Any]]]) -> str:
    lines = [
        "| Показатель | " + " | ".join(label for label, _ in runs) + " |",
        "| --- |" + " ---: |" * len(runs),
    ]
    for title, key, fmt in METRICS:
        lines.append(f"| {title} | " + " | ".join(_cell(s, key, fmt) for _, s in runs) + " |")
    return "\n".join(lines)


def render(label: str, models: dict[str, str], summary: dict[str, Any], rows: Sequence[Any]) -> str:
    lines = [
        f"# Диалоговый замер бота — {label}",
        "",
        "Набор: `eval/dialogs/dialogs.json`, магазины шести сфер — `eval/dialogs/shops.json`."
        " Тот же граф в режиме песочницы.",
        "Модели: " + ", ".join(f"{k} — {v}" for k, v in models.items()) + ".",
        "",
        f"Реплик: {summary['turns']}, обращений к модели: {summary['llm_calls']} ("
        + ", ".join(f"{node} × {n}" for node, n in sorted(summary["calls_by_node"].items()))
        + ").",
        "",
        render_table([(label, summary)]),
        "",
        "| Проверка | Реплик | Успешно |",
        "| --- | ---: | ---: |",
    ]
    for name, value in summary["checks"].items():
        lines.append(f"| {CHECK_NAMES[name]} | {value['n']} | {value['rate']:.0%} |")
    for title, key in (("Сфера", "by_shop"), ("Тема", "by_tag")):
        lines += ["", f"| {title} | Реплик | Верно |", "| --- | ---: | ---: |"]
        for name, value in sorted(summary[key].items()):
            lines.append(f"| {name} | {value['n']} | {value['rate']:.0%} |")
    lines += ["", "## Не прошли", ""]
    failed = [r for r in rows if not all(r["checks"].values())]
    for r in failed:
        bad = ", ".join(CHECK_NAMES[k] for k, ok in r["checks"].items() if not ok)
        lines.append(f"- {r['dialog']} #{r['turn']} «{r['say']}» — {bad}.")
        lines.append(f"  Ответ: «{(r.get('reply') or '').strip()[:300]}»")
        if r["stats"]["guard_errors"]:
            lines.append("  Проверка: " + "; ".join(r["stats"]["guard_errors"])[:300])
    if not failed:
        lines.append("- нет")
    return "\n".join(lines) + "\n"
