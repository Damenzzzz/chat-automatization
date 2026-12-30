from dataclasses import asdict, dataclass
from datetime import date
from typing import Any

from sqlalchemy import Date, and_, case, cast, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.analytics.period import Period, timezone
from app.models import Conversation, Lead, LedgerEntry, Message, SearchLog

MIN_RATINGS = 5


@dataclass(frozen=True)
class Metrics:
    dialogs: int
    bot_resolved: int
    bot_resolved_share: float | None
    leads: int
    leads_total_kzt: int
    avg_response_ms: int | None
    spent_kzt: int = 0
    found_dialogs: int = 0
    leads_done: int = 0
    ratings: int = 0
    helpful: int = 0
    helpful_share: float | None = None


def _in_period(period: Period) -> Any:
    return and_(Message.created_at >= period.start, Message.created_at < period.end)


async def collect_metrics(session: AsyncSession, period: Period) -> Metrics:
    manager = aliased(Message)
    by_bot = and_(Message.role == "bot", Message.model.is_not(None))
    # Сначала сворачиваем сообщения периода до диалогов, потом смотрим сами диалоги.
    active = (
        select(
            Message.conversation_id.label("id"),
            func.bool_or(Message.role == "customer").label("asked"),
            func.sum(Message.latency_ms).filter(by_bot).label("latency"),
            func.count(Message.latency_ms).filter(by_bot).label("answers"),
        )
        .where(_in_period(period))
        .group_by(Message.conversation_id)
        .subquery()
    )
    without_human = and_(
        active.c.asked,
        Conversation.mode == "bot",
        ~exists().where(manager.conversation_id == active.c.id, manager.role == "manager"),
    )
    dialogs, resolved, latency = (
        await session.execute(
            select(
                func.count(case((active.c.asked, 1))),
                func.count(case((without_human, 1))),
                func.sum(active.c.latency) / func.nullif(func.sum(active.c.answers), 0),
            )
            .join(Conversation, Conversation.id == active.c.id)
            .where(Conversation.sandbox.is_(False))
        )
    ).one()

    leads, leads_total, leads_done = (
        await session.execute(
            select(
                func.count(Lead.id),
                func.coalesce(func.sum(Lead.total_kzt), 0),
                func.count(case((Lead.status == "done", 1))),
            )
            .outerjoin(Conversation, Conversation.id == Lead.conversation_id)
            .where(
                Lead.created_at >= period.start,
                Lead.created_at < period.end,
                Lead.status != "cancelled",
                Conversation.sandbox.isnot(True),
            )
        )
    ).one()

    spent = await session.scalar(
        select(func.coalesce(-func.sum(LedgerEntry.amount_kzt), 0)).where(
            LedgerEntry.type == "charge",
            LedgerEntry.created_at >= period.start,
            LedgerEntry.created_at < period.end,
        )
    )
    found = await session.scalar(
        select(func.count(func.distinct(SearchLog.conversation_id))).where(
            SearchLog.kind == "product",
            SearchLog.result_count > 0,
            SearchLog.created_at >= period.start,
            SearchLog.created_at < period.end,
        )
    )
    ratings, helpful = (
        await session.execute(
            select(
                func.count(Conversation.id),
                func.count(case((Conversation.helpful.is_(True), 1))),
            ).where(
                Conversation.rated_at >= period.start,
                Conversation.rated_at < period.end,
                Conversation.sandbox.is_(False),
            )
        )
    ).one()
    return Metrics(
        ratings=int(ratings),
        helpful=int(helpful),
        helpful_share=round(helpful / ratings, 4) if ratings >= MIN_RATINGS else None,
        spent_kzt=int(spent or 0),
        found_dialogs=int(found or 0),
        leads_done=int(leads_done or 0),
        dialogs=int(dialogs),
        bot_resolved=int(resolved),
        bot_resolved_share=round(int(resolved) / int(dialogs), 4) if dialogs else None,
        leads=int(leads),
        leads_total_kzt=int(leads_total or 0),
        avg_response_ms=round(latency) if latency is not None else None,
    )


def change_percent(current: float | None, previous: float | None) -> float | None:
    if current is None or not previous:
        return None
    return round((current - previous) / previous * 100, 1)


def compare(current: Metrics, previous: Metrics) -> dict[str, float | None]:
    now, before = asdict(current), asdict(previous)
    return {key: change_percent(now[key], before[key]) for key in now}


async def dialogs_by_day(session: AsyncSession, period: Period) -> list[tuple[date, int]]:
    day = cast(func.timezone(str(timezone()), Message.created_at), Date).label("day")
    active = (
        select(day, Message.conversation_id.label("id"))
        .where(Message.role == "customer", _in_period(period))
        .distinct()
        .subquery()
    )
    rows = await session.execute(
        select(active.c.day, func.count())
        .join(Conversation, Conversation.id == active.c.id)
        .where(Conversation.sandbox.is_(False))
        .group_by(active.c.day)
    )
    counts = {row[0]: int(row[1]) for row in rows}
    return [(d, counts.get(d, 0)) for d in period.dates()]
