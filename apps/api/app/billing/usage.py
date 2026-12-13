import uuid
from datetime import date
from decimal import Decimal
from math import ceil

from pydantic import BaseModel
from sqlalchemy import Date, case, cast, func, literal, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics.period import Period, timezone
from app.models import LedgerEntry, Message


class UsageMetrics(BaseModel):
    paid_replies: int
    charged_kzt: int
    bot_replies: int
    uncharged_replies: int
    cost_usd: Decimal
    tokens_in: int
    tokens_out: int
    cached_tokens: int
    model_calls: int


class UsageDay(UsageMetrics):
    day: date


class UsageTotal(UsageMetrics):
    cost_kzt: int
    margin_kzt: int
    margin_pct: Decimal | None
    average_reply_kzt: int | None
    uncharged_pct: Decimal | None


def _percent(numerator: int, denominator: int) -> Decimal | None:
    if denominator == 0:
        return None
    return Decimal(numerator * 10_000 // denominator).scaleb(-2)


def summarize_usage(metrics: UsageMetrics, kzt_per_usd: Decimal) -> UsageTotal:
    cost_kzt = ceil(metrics.cost_usd * kzt_per_usd)
    margin_kzt = metrics.charged_kzt - cost_kzt
    return UsageTotal(
        paid_replies=metrics.paid_replies,
        charged_kzt=metrics.charged_kzt,
        bot_replies=metrics.bot_replies,
        uncharged_replies=metrics.uncharged_replies,
        cost_usd=metrics.cost_usd,
        tokens_in=metrics.tokens_in,
        tokens_out=metrics.tokens_out,
        cached_tokens=metrics.cached_tokens,
        model_calls=metrics.model_calls,
        cost_kzt=cost_kzt,
        margin_kzt=margin_kzt,
        margin_pct=_percent(margin_kzt, metrics.charged_kzt),
        average_reply_kzt=metrics.charged_kzt // metrics.paid_replies
        if metrics.paid_replies
        else None,
        uncharged_pct=_percent(metrics.uncharged_replies, metrics.bot_replies),
    )


async def collect_usage(
    session: AsyncSession, tenant_id: uuid.UUID, period: Period
) -> tuple[list[UsageDay], UsageMetrics]:
    zone = str(period.zone or timezone())
    start, end = period.start, period.end
    charge_day = cast(func.timezone(zone, LedgerEntry.created_at), Date).label("day")
    reply_day = cast(func.timezone(zone, Message.created_at), Date).label("day")
    charge_filters = (
        LedgerEntry.tenant_id == tenant_id,
        LedgerEntry.type == "charge",
        LedgerEntry.amount_kzt < 0,
    )
    charged = select(LedgerEntry.id).where(*charge_filters, LedgerEntry.message_id == Message.id)
    calls = Message.trace["llm_calls"]
    call_count = case(
        (func.jsonb_typeof(calls) == "array", func.jsonb_array_length(calls)), else_=0
    )

    charges = (
        select(
            charge_day,
            func.count().label("paid_replies"),
            (-func.sum(LedgerEntry.amount_kzt)).label("charged_kzt"),
            literal(0).label("bot_replies"),
            literal(0).label("uncharged_replies"),
            literal(0).label("cost_usd"),
            literal(0).label("tokens_in"),
            literal(0).label("tokens_out"),
            literal(0).label("cached_tokens"),
            literal(0).label("model_calls"),
        )
        .where(*charge_filters, LedgerEntry.created_at >= start, LedgerEntry.created_at < end)
        .group_by(charge_day)
    )
    replies = (
        select(
            reply_day,
            literal(0),
            literal(0),
            func.count(),
            func.count().filter(~charged.exists()),
            func.sum(Message.cost_usd),
            func.sum(Message.tokens_in),
            func.sum(Message.tokens_out),
            func.sum(Message.cached_tokens),
            func.sum(call_count),
        )
        .where(Message.tenant_id == tenant_id, Message.role == "bot")
        .where(Message.created_at >= start, Message.created_at < end)
        .group_by(reply_day)
    )
    daily = union_all(charges, replies).subquery()
    query = (
        select(
            daily.c.day,
            *(
                func.coalesce(func.sum(daily.c[name]), 0).label(name)
                for name in UsageMetrics.model_fields
            ),
        )
        .group_by(func.rollup(daily.c.day))
        .order_by(daily.c.day.desc().nulls_last())
    )
    rows = (await session.execute(query)).mappings().all()
    return [UsageDay.model_validate(row) for row in rows[:-1]], UsageMetrics.model_validate(
        rows[-1]
    )
