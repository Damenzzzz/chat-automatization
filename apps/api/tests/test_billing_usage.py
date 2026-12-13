from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.analytics.period import Period
from app.billing.usage import UsageMetrics, collect_usage, summarize_usage
from app.db.session import tenant_session
from app.models import LedgerEntry, Message
from tests.analytics_helpers import dialog
from tests.conftest import create_user


@pytest.mark.parametrize(
    ("usd", "expected_cost", "expected_margin", "expected_pct"),
    [
        ("0.004000", 2, 1, "33.33"),
        ("0.008000", 4, -1, "-33.34"),
        ("0.008001", 5, -2, "-66.67"),
    ],
)
def test_usage_rounds_margin_down(
    usd: str, expected_cost: int, expected_margin: int, expected_pct: str
) -> None:
    metrics = UsageMetrics(
        paid_replies=2,
        charged_kzt=3,
        bot_replies=3,
        uncharged_replies=1,
        cost_usd=Decimal(usd),
        tokens_in=0,
        tokens_out=0,
        cached_tokens=0,
        model_calls=0,
    )

    total = summarize_usage(metrics, Decimal(500))

    assert total.cost_kzt == expected_cost
    assert total.margin_kzt == expected_margin
    assert total.margin_pct == Decimal(expected_pct)
    assert total.average_reply_kzt == 1
    assert total.uncharged_pct == Decimal("33.33")


async def test_usage_combines_reply_and_charge_days(owner_engine: AsyncEngine) -> None:
    tenant_id, *_ = await create_user(owner_engine)
    started = datetime(2026, 10, 11, 18, 59, 59, tzinfo=UTC)
    charged_at = datetime(2026, 10, 11, 19, tzinfo=UTC)
    conversation_id = await dialog(owner_engine, tenant_id, started, latency=None)
    async with tenant_session(tenant_id) as session:
        message = Message(
            tenant_id=tenant_id,
            conversation_id=conversation_id,
            created_at=started,
            role="bot",
            cost_usd=Decimal("0.003000"),
            tokens_in=45,
            tokens_out=21,
            cached_tokens=5,
            trace={"llm_calls": [{}, {}]},
        )
        session.add(message)
        await session.flush()
        session.add_all(
            [
                LedgerEntry(
                    tenant_id=tenant_id,
                    type="charge",
                    message_id=message.id,
                    amount_kzt=-10,
                    created_at=charged_at,
                ),
                LedgerEntry(
                    tenant_id=tenant_id,
                    type="charge",
                    amount_kzt=-5,
                    created_at=charged_at,
                ),
                LedgerEntry(
                    tenant_id=tenant_id,
                    type="refund",
                    amount_kzt=5,
                    created_at=charged_at,
                ),
            ]
        )

    async with tenant_session(tenant_id) as session:
        days, total = await collect_usage(
            session, tenant_id, Period(date(2026, 10, 11), date(2026, 10, 12))
        )
        _, first_day_total = await collect_usage(
            session, tenant_id, Period(date(2026, 10, 11), date(2026, 10, 11))
        )

    assert [row.day for row in days] == [date(2026, 10, 12), date(2026, 10, 11)]
    assert days[0].charged_kzt == 15
    assert days[0].paid_replies == 2
    assert days[0].cost_usd == Decimal(0)
    assert days[1].charged_kzt == 0
    assert days[1].cost_usd == Decimal("0.003000")
    assert first_day_total.uncharged_replies == 0
    assert total == UsageMetrics(
        paid_replies=2,
        charged_kzt=15,
        bot_replies=1,
        uncharged_replies=0,
        cost_usd=Decimal("0.003000"),
        tokens_in=45,
        tokens_out=21,
        cached_tokens=5,
        model_calls=2,
    )
