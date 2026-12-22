import math
from datetime import date, timedelta
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics.period import Period, local_midnight
from app.billing.pricing import load_pricing
from app.llm.pricing import COST_QUANT


class AdminSummaryTenantsOut(BaseModel):
    total: int
    active: int
    onboarding: int
    suspended: int
    new: int
    active_7d: int


class AdminSummaryPeriodOut(BaseModel):
    new_tenants: int
    topups_kzt: int
    charged_kzt: int
    cost_usd: Decimal
    cost_kzt: int
    margin_kzt: int
    margin_usd: Decimal
    dialogs: int
    bot_replies: int
    leads: int


class AdminSummaryDayOut(BaseModel):
    day: date
    topups_kzt: int
    charged_kzt: int
    cost_usd: Decimal
    cost_kzt: int
    margin_kzt: int
    dialogs: int
    bot_replies: int
    leads: int


class AdminSummaryOut(BaseModel):
    days: int
    date_from: date
    date_to: date
    timezone: str
    kzt_per_usd: Decimal
    tenants: AdminSummaryTenantsOut
    current: AdminSummaryPeriodOut
    previous: AdminSummaryPeriodOut
    daily: list[AdminSummaryDayOut]


def _period_out(
    *,
    new_tenants: int,
    topups_kzt: int,
    charged_kzt: int,
    cost_usd: Decimal,
    rate: Decimal,
    dialogs: int,
    bot_replies: int,
    leads: int,
) -> AdminSummaryPeriodOut:
    cost_kzt = math.ceil(cost_usd * rate)
    margin_kzt = charged_kzt - cost_kzt
    margin_usd = ((Decimal(charged_kzt) / rate) - cost_usd).quantize(COST_QUANT)
    return AdminSummaryPeriodOut(
        new_tenants=new_tenants,
        topups_kzt=topups_kzt,
        charged_kzt=charged_kzt,
        cost_usd=cost_usd,
        cost_kzt=cost_kzt,
        margin_kzt=margin_kzt,
        margin_usd=margin_usd,
        dialogs=dialogs,
        bot_replies=bot_replies,
        leads=leads,
    )


async def collect_admin_summary(session: AsyncSession, period: Period) -> AdminSummaryOut:
    previous = period.previous()
    active_since = local_midnight(period.last - timedelta(days=6), period.zone)
    totals_row = (
        (
            await session.execute(
                text(
                    "SELECT * FROM admin_summary_totals("
                    ":cur_start, :cur_end, :prev_start, :prev_end, :active_since)"
                ),
                {
                    "cur_start": period.start,
                    "cur_end": period.end,
                    "prev_start": previous.start,
                    "prev_end": previous.end,
                    "active_since": active_since,
                },
            )
        )
        .mappings()
        .one()
    )
    daily_rows = (
        (
            await session.execute(
                text("SELECT * FROM admin_summary_daily(:cur_start, :cur_end, :tz)"),
                {"cur_start": period.start, "cur_end": period.end, "tz": str(period.zone)},
            )
        )
        .mappings()
        .all()
    )
    pricing = await load_pricing(session)
    rate = pricing.kzt_per_usd

    by_day = {row["day"]: row for row in daily_rows}
    daily: list[AdminSummaryDayOut] = []
    for day in period.dates():
        row = by_day.get(day)
        if row is None:
            daily.append(
                AdminSummaryDayOut(
                    day=day,
                    topups_kzt=0,
                    charged_kzt=0,
                    cost_usd=Decimal(0),
                    cost_kzt=0,
                    margin_kzt=0,
                    dialogs=0,
                    bot_replies=0,
                    leads=0,
                )
            )
            continue
        cost_usd = Decimal(row["cost_usd"])
        cost_kzt = math.ceil(cost_usd * rate)
        charged_kzt = int(row["charged_kzt"])
        daily.append(
            AdminSummaryDayOut(
                day=day,
                topups_kzt=int(row["topups_kzt"]),
                charged_kzt=charged_kzt,
                cost_usd=cost_usd,
                cost_kzt=cost_kzt,
                margin_kzt=charged_kzt - cost_kzt,
                dialogs=int(row["dialogs"]),
                bot_replies=int(row["bot_replies"]),
                leads=int(row["leads"]),
            )
        )

    return AdminSummaryOut(
        days=period.days,
        date_from=period.first,
        date_to=period.last,
        timezone=str(period.zone),
        kzt_per_usd=rate,
        tenants=AdminSummaryTenantsOut(
            total=int(totals_row["tenants_total"]),
            active=int(totals_row["tenants_active"]),
            onboarding=int(totals_row["tenants_onboarding"]),
            suspended=int(totals_row["tenants_suspended"]),
            new=int(totals_row["tenants_new_cur"]),
            active_7d=int(totals_row["tenants_active_7d"]),
        ),
        current=_period_out(
            new_tenants=int(totals_row["tenants_new_cur"]),
            topups_kzt=int(totals_row["topups_kzt_cur"]),
            charged_kzt=int(totals_row["charged_kzt_cur"]),
            cost_usd=Decimal(totals_row["cost_usd_cur"]),
            rate=rate,
            dialogs=int(totals_row["dialogs_cur"]),
            bot_replies=int(totals_row["bot_replies_cur"]),
            leads=int(totals_row["leads_cur"]),
        ),
        previous=_period_out(
            new_tenants=int(totals_row["tenants_new_prev"]),
            topups_kzt=int(totals_row["topups_kzt_prev"]),
            charged_kzt=int(totals_row["charged_kzt_prev"]),
            cost_usd=Decimal(totals_row["cost_usd_prev"]),
            rate=rate,
            dialogs=int(totals_row["dialogs_prev"]),
            bot_replies=int(totals_row["bot_replies_prev"]),
            leads=int(totals_row["leads_prev"]),
        ),
        daily=daily,
    )
