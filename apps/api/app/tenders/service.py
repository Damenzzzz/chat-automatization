from datetime import datetime, timedelta
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.agent.prompt import money
from app.analytics.period import timezone
from app.automations.base import (
    Context,
    Outcome,
    Preview,
    PreviewItem,
    Recipients,
    Service,
    plural,
    web_url,
)
from app.models import Tender, TenderSearch
from app.tenders.source import CONTROL, get_source
from app.tenders.sync import NewTender, crawl

EVERY = timedelta(minutes=55)
REMEMBER_SECONDS = 30 * 24 * 3600
LISTED = 10
ACTIVE_STAGES = ("watching", "preparing")


class TenderSettings(BaseModel):
    remind_days: int = Field(default=3, ge=1, le=14)
    recipients: Recipients = "owner"


def short(text: str, limit: int = 120) -> str:
    line = " ".join(CONTROL.sub(" ", text).split())
    return line if len(line) <= limit else line[: limit - 1].rstrip() + "…"


def deadline_text(moment: datetime | None) -> str:
    if moment is None:
        return "срок не указан"
    return "приём до " + moment.astimezone(timezone()).strftime("%d.%m %H:%M")


def line(title: str, amount: int | None, deadline: datetime | None) -> str:
    parts = [short(title)]
    if amount is not None:
        parts.append(money(amount))
    parts.append(deadline_text(deadline))
    return "• " + " — ".join(parts)


def new_text(items: list[NewTender]) -> str:
    count = len(items)
    head = f"Нашли {count} {plural(count, 'новый лот', 'новых лота', 'новых лотов')} госзакупок:"
    lines = [line(item.title, item.amount_kzt, item.deadline_at) for item in items[:LISTED]]
    if count > LISTED:
        lines.append(f"…и ещё {count - LISTED}")
    return "\n".join([head, *lines, "", web_url("/tenders?stage=new")])


def remind_text(rows: list[Any]) -> str:
    head = "Скоро заканчивается приём заявок:"
    lines = [line(row.title, row.amount_kzt, row.deadline_at) for row in rows[:LISTED]]
    return "\n".join([head, *lines, "", web_url("/tenders?stage=preparing")])


async def closing(ctx: Context, days: int) -> list[Any]:
    rows = await ctx.session.execute(
        select(Tender.id, Tender.title, Tender.amount_kzt, Tender.deadline_at)
        .where(
            Tender.stage.in_(ACTIVE_STAGES),
            Tender.deadline_at > ctx.now,
            Tender.deadline_at <= ctx.now + timedelta(days=days),
        )
        .order_by(Tender.deadline_at)
        .limit(50)
    )
    return list(rows)


class Tenders(Service[TenderSettings]):
    kind = "tenders"
    title = "Госзакупки"
    description = (
        "Раз в час ищет новые лоты по вашим поискам в разделе «Закупки» и пишет о них"
        " в Telegram. Напоминает, когда по лоту в работе скоро закончится приём заявок."
    )
    default_enabled = True
    cooldown = int(EVERY.total_seconds())
    settings_model = TenderSettings

    def due(
        self,
        settings: TenderSettings,
        state: dict[str, Any],
        last_run_at: datetime | None,
        ctx_now: datetime,
    ) -> bool:
        return last_run_at is None or ctx_now - last_run_at >= EVERY

    async def preview(self, ctx: Context, settings: TenderSettings) -> Preview:
        searches = int(
            await ctx.session.scalar(
                select(func.count()).select_from(TenderSearch).where(TenderSearch.is_active)
            )
            or 0
        )
        source = "подключён" if get_source() else "не подключён — работает только ручное добавление"
        rows = await closing(ctx, settings.remind_days)
        return Preview(
            summary=f"Активных поисков: {searches}. Портал госзакупок {source}."
            f" Лотов в работе с концом приёма в ближайшие {settings.remind_days} дн.: {len(rows)}.",
            items=[
                PreviewItem(
                    title=short(row.title), detail=deadline_text(row.deadline_at), href="/tenders"
                )
                for row in rows[:15]
            ],
        )

    async def run(self, ctx: Context, settings: TenderSettings) -> Outcome:
        redis = ctx.deps.redis
        details: dict[str, Any] = {"found": 0, "new": 0, "reminded": 0}
        source = get_source()
        if source is not None:
            result = await crawl(ctx.session, ctx.tenant_id, source, ctx.now)
            details.update(found=result.found, new=len(result.new), errors=result.errors)
            if result.denied:
                details["denied"] = True
            fresh = [
                item
                for item in result.new
                if await redis.set(f"tender-new:{item.id}", "1", nx=True, ex=REMEMBER_SECONDS)
            ]
            if fresh and not ctx.manual:
                await ctx.tell(new_text(fresh), settings.recipients)
        due = []
        if not ctx.manual:
            for row in await closing(ctx, settings.remind_days):
                key = f"tender-remind:{row.id}:{int(row.deadline_at.timestamp())}"
                if await redis.set(key, "1", nx=True, ex=REMEMBER_SECONDS):
                    due.append(row)
            if due:
                await ctx.tell(remind_text(due), settings.recipients)
        details["reminded"] = len(due)
        if not details["new"] and not due:
            return Outcome("empty", "Новых лотов и близких сроков нет", details)
        return Outcome(
            "ok",
            f"Новых лотов: {details['new']}, напоминаний о сроке: {len(due)}",
            details,
        )
