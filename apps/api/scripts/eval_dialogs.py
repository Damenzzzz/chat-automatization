"""Диалоговый замер бота: шесть сфер, диалоги из нескольких реплик, настоящая модель.

Печатает долю верных ответов, долю ложных передач менеджеру, повторы модели, цену и
задержку реплики. Магазины — отдельные, без пользователей: войти в них нельзя.
"""

import argparse
import asyncio
import datetime as dt
import json
import time
import uuid
from collections.abc import Sequence
from datetime import time as clock
from pathlib import Path
from typing import Any

from pydantic import BaseModel
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert

from app.agent.checkpoint import close_checkpointer, get_checkpointer
from app.agent.dialog_eval import false_handoff, judge_turn, render, render_table, summarize
from app.agent.dialog_eval import turn_stats as stats_of
from app.agent.nodes import AgentDeps
from app.agent.runtime import Agent
from app.agent.sandbox import sandbox_conversation
from app.catalog.normalize import name_hash
from app.catalog.reindex import reindex_tenant
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.db.session import tenant_session
from app.llm import LLM, GeminiLLM, LLMResponse, Message, Tool
from app.mlclient import get_ml_client
from app.models import (
    BookingSettings,
    BotProfile,
    Conversation,
    KbChunk,
    Product,
    Staff,
    StaffHours,
    Tenant,
)
from app.niches import find_niche, preset_values
from scripts.eval_search import ROOT, ml_backends

DIALOGS = ROOT / "eval" / "dialogs"
NAMESPACE = uuid.UUID("7e1a1700-0000-4000-8000-0000000d1a10")


def shop_id(key: str) -> uuid.UUID:
    return uuid.uuid5(NAMESPACE, key)


class SilentQueue:
    async def enqueue(self, *args: Any, **kwargs: Any) -> None:
        return None


class OverBudgetError(RuntimeError):
    pass


class CountingLLM:
    """Считает каждое обращение к модели, в том числе повторы после сбоя сети."""

    def __init__(self, limit: int | None = None) -> None:
        self.requests = 0
        self.retries = 0
        self.limit = limit
        self.inner: LLM = GeminiLLM(get_settings(), sleep=self._sleep)

    async def _sleep(self, delay: float) -> None:
        self.retries += 1
        await asyncio.sleep(delay)

    @property
    def calls(self) -> int:
        return self.requests + self.retries

    async def generate(
        self,
        model: str,
        messages: Sequence[Message],
        tools: Sequence[Tool] | None = None,
        response_schema: type[BaseModel] | None = None,
        thinking: str | None = None,
    ) -> LLMResponse:
        if self.limit is not None and self.calls >= self.limit:
            raise OverBudgetError(f"лимит обращений к модели исчерпан: {self.limit}")
        self.requests += 1
        return await self.inner.generate(
            model, messages, tools=tools, response_schema=response_schema, thinking=thinking
        )


async def seed_shop(shop: dict[str, Any]) -> None:
    tenant_id = shop_id(shop["key"])
    niche = find_niche(shop["niche"])
    if niche is None:
        raise SystemExit(f"нет сферы {shop['niche']}")
    preset = preset_values(niche)
    profile = {
        "tone": preset["tone"],
        "greeting": preset["greeting"],
        "rules": {**preset["rules"], **shop.get("rules", {})},
    }
    products = [
        {
            "tenant_id": tenant_id,
            "sku": item.get("sku"),
            "name": item["name"],
            "name_hash": name_hash(item["name"]),
            "category": item.get("category"),
            "price": item["price"],
            "stock": item.get("stock"),
            "description": item.get("description"),
            "attributes": item.get("attributes", {}),
            "duration_min": item.get("duration_min"),
        }
        for item in shop["products"]
    ]
    kb = [{"tenant_id": tenant_id, "position": 0, **item} for item in shop["kb"]]
    async with tenant_session(tenant_id) as session:
        tenant = {
            "id": tenant_id,
            "name": shop["name"],
            "niche": shop["niche"],
            "city": shop["city"],
            "status": "onboarding",
        }
        await session.execute(
            insert(Tenant)
            .values(tenant)
            .on_conflict_do_update(index_elements=[Tenant.id], set_=tenant)
        )
        await session.execute(
            insert(BotProfile)
            .values(tenant_id=tenant_id, version=1, is_active=True, **profile)
            .on_conflict_do_update(
                index_elements=[BotProfile.tenant_id, BotProfile.version], set_=profile
            )
        )
        await session.execute(delete(Product))
        await session.execute(delete(KbChunk))
        await session.execute(insert(Product).values(products))
        await session.execute(insert(KbChunk).values(kb))
        staff = shop.get("booking", {}).get("staff", [])
        if staff and await session.scalar(select(BookingSettings.id)) is None:
            session.add(BookingSettings(tenant_id=tenant_id, enabled=True, step_min=60))
            for position, person in enumerate(staff):
                row = Staff(tenant_id=tenant_id, name=person["name"], position=position)
                session.add(row)
                await session.flush()
                session.add_all(
                    StaffHours(
                        tenant_id=tenant_id,
                        staff_id=row.id,
                        weekday=weekday,
                        start_time=clock.fromisoformat(person["start"]),
                        end_time=clock.fromisoformat(person["end"]),
                    )
                    for weekday in range(7)
                )
    stats = await reindex_tenant(tenant_id, get_ml_client())
    print(f"{shop['key']}: {stats.products} товаров, {stats.kb_chunks} статей базы знаний")


async def seeded(shop: dict[str, Any]) -> bool:
    async with tenant_session(shop_id(shop["key"])) as session:
        return bool(await session.scalar(select(Product.id).limit(1)))


async def back_to_bot(tenant_id: uuid.UUID, conversation_id: uuid.UUID) -> None:
    async with tenant_session(tenant_id) as session:
        await session.execute(
            update(Conversation).where(Conversation.id == conversation_id).values(mode="bot")
        )


def explain(result: Any) -> str:
    parts = []
    for step in result.trace:
        node = step.get("node")
        if node == "understand":
            keys = ("source", "lang", "intent", "complexity", "follow_up", "kb_query")
            brief = {k: step.get(k) for k in keys}
            parts.append("understand " + json.dumps(brief, ensure_ascii=False))
        elif node in ("retrieve", "kb"):
            relaxed = step.get("relaxed") or ""
            parts.append(f"{node} «{step.get('query')}» → {step.get('found')} {relaxed}")
        elif node == "tools":
            parts.append("tools " + json.dumps(step.get("calls"), ensure_ascii=False, default=str))
        elif node == "guard_out" and not step.get("ok"):
            parts.append("guard_out ✗ " + "; ".join(step.get("errors", [])))
        elif node == "guard_out" and step.get("promised_manager"):
            parts.append("guard_out: обещание менеджера → передача")
        elif node in ("fallback", "handoff"):
            parts.append(node)
        elif node == "meter" and step.get("unanswered"):
            parts.append("meter: unanswered")
    return "\n    ".join(parts)


async def run_dialog(agent: Agent, dialog: dict[str, Any], tag: str, verbose: bool) -> list[Any]:
    tenant_id = shop_id(dialog["shop"])
    conversation_id = await sandbox_conversation(tenant_id, f"dialogs-{tag}-{dialog['id']}")
    rows = []
    for number, turn in enumerate(dialog["turns"], start=1):
        expect = turn.get("expect", {})
        started = time.perf_counter()
        result = await agent.run(
            tenant_id=tenant_id, conversation_id=conversation_id, text=turn["say"], sandbox=True
        )
        latency = (time.perf_counter() - started) * 1000
        answer = {"reply": result.reply, "human_mode": result.human_mode, "trace": result.trace}
        row = {
            "dialog": dialog["id"],
            "shop": dialog["shop"],
            "tags": dialog.get("tags", []),
            "turn": number,
            "say": turn["say"],
            "reply": result.reply,
            "intent": result.intent,
            "lang": result.lang,
            "checks": judge_turn(expect, answer),
            "expect_handoff": expect.get("handoff", False),
            "false_handoff": false_handoff(expect, answer),
            "stats": stats_of(result.trace, result.usage),
            "latency_ms": latency,
            "trace": result.trace,
        }
        rows.append(row)
        if verbose:
            mark = "✓" if all(row["checks"].values()) else "✗"
            print(f"\n{mark} {dialog['id']} #{number} › {turn['say']}")
            print(f"    {explain(result)}")
            print(f"  ‹ {result.reply}")
            print(f"    {row['checks']} calls={row['stats']['calls_by_node']}")
        if result.human_mode:
            await back_to_bot(tenant_id, conversation_id)
    return rows


def compare(paths: Sequence[Path]) -> str:
    runs = []
    for path in paths:
        data = json.loads(path.read_text(encoding="utf-8"))
        runs.append((data["label"], data["summary"]))
    return render_table(runs)


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--label", default="замер", help="имя прогона в отчёте и в имени файла")
    parser.add_argument("--out", type=Path, default=ROOT / "eval" / "results" / "dialogs")
    parser.add_argument("--date", default=dt.date.today().isoformat())
    parser.add_argument("--set", default="dialogs", help="набор: dialogs или extra")
    parser.add_argument("--only", nargs="*", help="id диалогов или их начало")
    parser.add_argument("--seed", action="store_true", help="пересоздать каталоги магазинов")
    parser.add_argument("--max-calls", type=int, help="остановиться на этом числе обращений")
    parser.add_argument("--verbose", action="store_true", help="печатать ход каждой реплики")
    parser.add_argument("--parallel", type=int, default=2, help="диалогов одновременно")
    parser.add_argument("--no-save", action="store_true")
    parser.add_argument("--compare", type=Path, nargs="+", help="только сравнить готовые прогоны")
    args = parser.parse_args()
    if args.compare:
        print(compare(args.compare))
        return
    configure_logging("WARNING")
    settings = get_settings()
    if settings.gemini_api_key is None or not settings.gemini_api_key.get_secret_value():
        raise SystemExit("нужен GEMINI_API_KEY: замер идёт на настоящей модели")
    backends = await ml_backends()
    shops = json.loads((DIALOGS / "shops.json").read_text(encoding="utf-8"))
    dialogs = json.loads((DIALOGS / f"{args.set}.json").read_text(encoding="utf-8"))
    if args.only:
        dialogs = [d for d in dialogs if any(d["id"].startswith(p) for p in args.only)]
    for shop in shops:
        if args.seed or not await seeded(shop):
            await seed_shop(shop)

    llm = CountingLLM(args.max_calls)
    agent = Agent(
        AgentDeps(llm=llm, ml=get_ml_client(), queue=SilentQueue()), await get_checkpointer()
    )
    tag = uuid.uuid4().hex[:8]
    gate = asyncio.Semaphore(max(1, args.parallel))
    done = 0

    async def one(dialog: dict[str, Any]) -> list[Any]:
        nonlocal done
        async with gate:
            try:
                return await run_dialog(agent, dialog, tag, args.verbose)
            except OverBudgetError as exc:
                print(f"\n{dialog['id']}: {exc}")
                return []
            finally:
                done += 1
                if not args.verbose:
                    print(f"\r{done}/{len(dialogs)}", end="", flush=True)

    try:
        rows: list[Any] = [row for part in await asyncio.gather(*map(one, dialogs)) for row in part]
    finally:
        await close_checkpointer()
    print()
    models = {
        "разбор": settings.llm_model_router,
        "ответ": settings.llm_model_reply,
        "сложный диалог": settings.llm_model_complex,
        "эмбеддинги": backends["embedder"],
        "реранкер": backends["reranker"],
    }
    summary = summarize(rows)
    report = render(f"{args.date}, {args.label}", models, summary, rows)
    if not args.no_save:
        args.out.mkdir(parents=True, exist_ok=True)
        name = f"{args.date}-{args.label.replace(' ', '-')}"
        payload = {
            "label": args.label,
            "models": models,
            "requests": llm.requests,
            "network_retries": llm.retries,
            "summary": summary,
            "rows": rows,
        }
        (args.out / f"{name}.json").write_text(
            json.dumps(payload, ensure_ascii=False, indent=2, default=str) + "\n", encoding="utf-8"
        )
        (args.out / f"{name}.md").write_text(report, encoding="utf-8")
    print(report)
    print(f"Обращений к модели: {llm.calls} (из них повторов после сбоя сети: {llm.retries})")


if __name__ == "__main__":
    asyncio.run(main())
