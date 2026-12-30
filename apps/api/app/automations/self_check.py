"""Бот проверяет себя сам, когда магазин поменял каталог, знания или характер."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import structlog
from pydantic import BaseModel
from redis.asyncio import Redis
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.checks import run_check
from app.agent.runtime import Agent
from app.automations.base import ROLES, Context, Outcome, Preview, Recipients, Service, web_url
from app.billing.alerts import send_owner_message
from app.channels.types import ChannelAdapter
from app.core.queue import get_queue
from app.db.session import tenant_session
from app.llm import LLM, LLMError
from app.models import Automation, AutomationRun, BotProfile, KbChunk, Notification, Product

SELF_CHECK = "self_check_bot"
QUESTIONS = 12
LISTED = 5
WORK_HOURS = range(9, 21)
CHECK_EVERY = timedelta(minutes=55)
log = structlog.get_logger()


class SelfCheckSettings(BaseModel):
    recipients: Recipients = "owner"


async def fingerprint(session: AsyncSession) -> str | None:
    """Отпечаток того, по чему бот отвечает. Цена и остаток не в счёт: их он берёт из базы."""
    goods = func.concat_ws("|", Product.name, Product.sku, Product.category, Product.description)
    products = (
        await session.execute(
            select(func.count(), func.sum(func.hashtext(goods))).where(Product.is_active)
        )
    ).one()
    chunks = (
        await session.execute(
            select(
                func.count(),
                func.sum(func.hashtext(func.concat_ws("|", KbChunk.title, KbChunk.text))),
            )
        )
    ).one()
    if not products[0] and not chunks[0]:
        return None
    version = await session.scalar(select(BotProfile.version).where(BotProfile.is_active))
    return "/".join(str(part or 0) for part in (version, *products, *chunks))


class SelfCheck(Service[SelfCheckSettings]):
    kind = "self_check"
    title = "Самопроверка бота"
    description = (
        "Когда вы меняете товары, базу знаний или характер, бот сам отвечает на пробные вопросы"
        " и сообщает, если где-то ошибся. Не чаще раза в день."
    )
    settings_model = SelfCheckSettings

    def due(
        self,
        settings: SelfCheckSettings,
        state: dict[str, Any],
        last_run_at: datetime | None,
        ctx_now: datetime,
    ) -> bool:
        return last_run_at is None or ctx_now - last_run_at >= CHECK_EVERY

    async def preview(self, ctx: Context, settings: SelfCheckSettings) -> Preview:
        current = await fingerprint(ctx.session)
        if current is None:
            return Preview(summary="Проверять пока нечего: каталог и база знаний пусты.")
        if current == ctx.state.get("checked"):
            return Preview(summary="После последней проверки ничего не менялось.")
        return Preview(summary=f"Есть изменения: бот ответит на {QUESTIONS} пробных вопросов.")

    async def run(self, ctx: Context, settings: SelfCheckSettings) -> Outcome:
        current = await fingerprint(ctx.session)
        if current is None:
            return Outcome("empty", "Проверять пока нечего: каталог и база знаний пусты")
        today = ctx.local.date().isoformat()
        if not ctx.manual:
            if current == ctx.state.get("checked") or ctx.state.get("asked_on") == today:
                return Outcome("empty", "Изменений нет")
            # Владелец ещё правит магазин: ждём час без изменений.
            if current != ctx.state.get("seen"):
                ctx.state["seen"] = current
                return Outcome("empty", "Ждём, пока закончатся правки")
            if ctx.local.hour not in WORK_HOURS:
                return Outcome("empty", "Проверим днём")
        ctx.state["asked_on"] = today
        await get_queue().enqueue(
            SELF_CHECK, str(ctx.tenant_id), job_id=f"self-check:{ctx.tenant_id}"
        )
        if ctx.manual:
            return Outcome("ok", "Проверка началась, отчёт появится через пару минут")
        return Outcome("empty", "Проверка началась")


def message(report: dict[str, Any]) -> str:
    wrong = [item["question"] for item in report["items"] if not item["correct"]]
    lines = [
        f"Бот проверил себя после изменений: верно {report['correct']} из {report['total']}.",
        "Ошибся на вопросах:",
        *(f"- «{question}»" for question in wrong[:LISTED]),
    ]
    if len(wrong) > LISTED:
        lines.append(f"и ещё {len(wrong) - LISTED}")
    lines.append(f"Посмотреть и поправить: {web_url('/bot')}")
    return "\n".join(lines)


async def self_check(
    tenant_id: uuid.UUID,
    agent: Agent,
    llm: LLM | None,
    redis: Redis,
    adapters: dict[str, ChannelAdapter],
) -> str:
    if llm is None:
        return "skipped"
    async with tenant_session(tenant_id) as session:
        current = await fingerprint(session)
    try:
        report = await run_check(agent, llm, redis, tenant_id, QUESTIONS)
    except LLMError as exc:
        log.warning("self_check.failed", tenant_id=str(tenant_id), error=str(exc))
        return "failed"
    correct, total = report["correct"], report["total"]
    async with tenant_session(tenant_id) as session:
        row = await session.scalar(
            select(Automation).where(Automation.kind == SelfCheck.kind).with_for_update()
        )
        recipients = "owner"
        if row is not None:
            row.state = {**row.state, "checked": current}
            recipients = SelfCheckSettings.model_validate(row.settings).recipients
        session.add(
            AutomationRun(
                tenant_id=tenant_id,
                kind=SelfCheck.kind,
                trigger="schedule",
                status="ok",
                summary=f"Верных ответов {correct} из {total}",
                details={"correct": correct, "total": total},
                created_at=datetime.now(UTC),
            )
        )
        if correct < total:
            session.add(
                Notification(
                    tenant_id=tenant_id,
                    kind=SelfCheck.kind,
                    text=f"Бот проверил себя: верно {correct} из {total}",
                    details={"correct": correct, "total": total},
                )
            )
    if correct < total:
        await send_owner_message(tenant_id, message(report), adapters, ROLES[recipients])
    return "ok"
