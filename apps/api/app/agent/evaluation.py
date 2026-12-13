"""Проверки ответа бота для сценарного замера (scripts/eval_agent.py)."""

import statistics
from collections import Counter
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from app.agent.guard import numbers
from app.channels.outgoing import mentioned_products

CHECKS = ("intent", "lang", "products", "kb", "reply", "handoff", "unanswered", "clean")
TOKEN_FIELDS = ("tokens_in", "cached_tokens", "tokens_out", "thought_tokens")
CHECK_NAMES = {
    "intent": "намерение",
    "lang": "язык ответа",
    "products": "нужный товар в ответе",
    "kb": "нужная статья базы знаний",
    "reply": "обязательный текст в ответе",
    "handoff": "передача менеджеру",
    "unanswered": "отметка «не знал ответа»",
    "clean": "ответ прошёл проверку с первого раза",
}


def named_skus(reply: str, context: list[dict[str, Any]]) -> set[str | None]:
    """Товары, названные в ответе: по названию или артикулу, а если бот перевёл
    название (казахский ответ) — по цене товара из данных."""
    products = [c for c in context if c.get("type") == "product"]
    by_id = {c["id"]: c.get("sku") for c in products}
    named = {by_id.get(i) for i in mentioned_products(reply, products, limit=None)}
    said = numbers(reply)
    named |= {c.get("sku") for c in products if c.get("price") and c["price"] in said}
    return named


def judge(expect: dict[str, Any], lang: str, turn: dict[str, Any]) -> dict[str, bool]:
    """turn: reply, intent, lang, human_mode, context, trace последнего хода."""
    reply = turn.get("reply") or ""
    context = turn.get("context", [])
    trace = turn.get("trace", [])
    checks: dict[str, bool] = {}
    if "intent" in expect:
        checks["intent"] = turn.get("intent") == expect["intent"]
    if lang in ("ru", "kk"):
        checks["lang"] = turn.get("lang") == lang
    if "skus_any" in expect:
        checks["products"] = bool(named_skus(reply, context) & set(expect["skus_any"]))
    if "kb_any" in expect:
        sources = {c.get("source") for c in context if c.get("type") == "kb"}
        checks["kb"] = bool(sources & set(expect["kb_any"]))
    if "reply_has" in expect:
        folded = reply.casefold().replace(" ", " ")
        checks["reply"] = all(part.casefold() in folded for part in expect["reply_has"])
    if "handoff" in expect:
        checks["handoff"] = bool(turn.get("human_mode")) == expect["handoff"]
    if "unanswered" in expect:
        meter: dict[str, Any] = next((t for t in trace if t.get("node") == "meter"), {})
        checks["unanswered"] = bool(meter.get("unanswered")) == expect["unanswered"]
    guards = [t for t in trace if t.get("node") == "guard_out"]
    fell_back = any(t.get("node") == "fallback" for t in trace)
    checks["clean"] = not fell_back and (not guards or bool(guards[0].get("ok")))
    return checks


def summarize_llm_usage(traces: Sequence[dict[str, Any]]) -> dict[str, Any]:
    calls_by_node: Counter[str] = Counter()
    tokens = dict.fromkeys(TOKEN_FIELDS, 0)
    turn_costs: list[Decimal] = []
    unpriced_calls = 0
    for trace in traces:
        turn_cost = Decimal(0)
        for call in trace.get("llm_calls", []):
            calls_by_node[call["node"]] += 1
            for field in TOKEN_FIELDS:
                tokens[field] += call.get(field, 0)
            cost = call.get("cost_usd")
            if cost is None:
                unpriced_calls += 1
            else:
                turn_cost += Decimal(cost)
        turn_costs.append(turn_cost)
    return {
        "calls_by_node": dict(calls_by_node),
        **tokens,
        "cost_usd": sum(turn_costs, Decimal(0)),
        "turn_cost_p50_usd": statistics.median(turn_costs) if turn_costs else Decimal(0),
        "unpriced_calls": unpriced_calls,
    }


def summarize(rows: Sequence[dict[str, Any]]) -> dict[str, Any]:
    by_check: dict[str, dict[str, float]] = {}
    for name in CHECKS:
        values = [r["checks"][name] for r in rows if name in r["checks"]]
        if values:
            by_check[name] = {"n": len(values), "rate": sum(values) / len(values)}
    passed = [all(r["checks"].values()) for r in rows]
    latency = [ms for r in rows for ms in r.get("latency_ms", [])]
    traces = [trace for r in rows for trace in r.get("turn_traces", [])]
    return {
        "scenarios": len(rows),
        "passed": sum(passed) / (len(passed) or 1),
        "checks": by_check,
        "fallbacks": sum(1 for r in rows if r.get("fallback")) / (len(rows) or 1),
        "latency_p50": statistics.median(latency) if latency else 0.0,
        "latency_max": max(latency) if latency else 0.0,
        "llm_usage": summarize_llm_usage(traces),
    }


def render(
    date: str, models: dict[str, str], summary: dict[str, Any], rows: Sequence[dict[str, Any]]
) -> str:
    total_usage = summary["llm_usage"]
    lines = [
        f"# Качество ответов бота — {date}",
        "",
        "Сценарии: `eval/agent_scenarios.jsonl`, демо-магазин «Цветы Пион», песочница"
        " (тот же граф, без каналов и списаний).",
        "Модели: " + ", ".join(f"{k} — {v}" for k, v in models.items()) + ".",
        "",
        f"Сценариев: {summary['scenarios']}, пройдено целиком: {summary['passed']:.0%}."
        f" Ответ заменён шаблоном «уточню у менеджера»: {summary['fallbacks']:.0%}.",
        f"Время хода: медиана {summary['latency_p50'] / 1000:.1f} с,"
        f" максимум {summary['latency_max'] / 1000:.1f} с.",
        f"Стоимость хода в USD по ценам из трассировки — медиана"
        f" {total_usage['turn_cost_p50_usd']:f}, сумма по всем ходам {total_usage['cost_usd']:f}.",
        "",
        "| Проверка | Сценариев | Успешно |",
        "| --- | ---: | ---: |",
    ]
    for name, value in summary["checks"].items():
        lines.append(f"| {CHECK_NAMES[name]} | {value['n']} | {value['rate']:.0%} |")
    lines += [
        "",
        "## Расход по сценариям",
        "",
        "Данные по всем ходам из `trace.llm_calls`. В `tokens_out` входят `thought_tokens`.",
        "",
        "| Сценарий | Вызовы по узлам | " + " | ".join(TOKEN_FIELDS) + " | cost_usd |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    usages = [
        (str(row["id"]), row.get("llm_usage") or summarize_llm_usage(row.get("turn_traces", [])))
        for row in rows
    ]
    for scenario, usage in [*usages, ("Итого", total_usage)]:
        by_node = ", ".join(
            f"{node} × {count}" for node, count in sorted(usage["calls_by_node"].items())
        )
        cost = f"{usage['cost_usd']:f}"
        if usage["unpriced_calls"]:
            cost += f" ({usage['unpriced_calls']} без цены)"
        cells = [scenario, by_node or "0", *(str(usage[field]) for field in TOKEN_FIELDS), cost]
        lines.append("| " + " | ".join(cells) + " |")
    lines += ["", "## Не прошли", ""]
    failed = [r for r in rows if not all(r["checks"].values())]
    for r in failed:
        bad = ", ".join(CHECK_NAMES[k] for k, ok in r["checks"].items() if not ok)
        lines.append(f"- {r['id']}. [{r['lang']}] «{r['turns'][-1]}» — {bad}.")
        lines.append(f"  Ответ: «{(r.get('reply') or '').strip()[:300]}»")
    if not failed:
        lines.append("- нет")
    return "\n".join(lines) + "\n"
