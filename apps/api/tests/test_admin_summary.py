import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.cli import SATUSHY_TENANT_ID
from app.db.session import tenant_session
from app.models import Conversation, Customer, Lead, LedgerEntry, Message
from app.seed import DEMO_TENANT_ID
from tests.analytics_helpers import dialog
from tests.billing_helpers import login_admin
from tests.conftest import FakeSender, create_user


async def test_summary_empty_db_returns_zeros(
    client: AsyncClient,
    sender: FakeSender,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    empty_now = datetime(2020, 1, 31, 12, 0, tzinfo=UTC)
    monkeypatch.setattr("app.routers.admin.today", lambda zone: empty_now.astimezone(zone).date())
    await login_admin(client, sender)
    before = (await client.get("/admin/summary")).json()

    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO tenants (id, name, status) VALUES (:id, 'Цветы Пион', 'active') "
                "ON CONFLICT DO NOTHING"
            ),
            {"id": DEMO_TENANT_ID},
        )
    async with tenant_session(DEMO_TENANT_ID) as session:
        session.add(
            LedgerEntry(
                tenant_id=DEMO_TENANT_ID,
                type="topup",
                amount_kzt=50_000,
                created_at=empty_now - timedelta(days=1),
            )
        )

    response = await client.get("/admin/summary")
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["days"] == 30
    assert data["tenants"] == {
        **before["tenants"],
        "new": 0,
        "active_7d": 0,
    }
    expected_zero = {
        "new_tenants": 0,
        "topups_kzt": 0,
        "charged_kzt": 0,
        "cost_usd": "0",
        "cost_kzt": 0,
        "margin_kzt": 0,
        "margin_usd": "0.000000",
        "dialogs": 0,
        "bot_replies": 0,
        "leads": 0,
    }
    assert data["current"] == expected_zero
    assert data["previous"] == expected_zero
    assert len(data["daily"]) == 30
    assert all(
        d["charged_kzt"] == 0 and d["cost_kzt"] == 0 and d["dialogs"] == 0 for d in data["daily"]
    )


async def test_owner_cannot_read_summary(client: AsyncClient, owner: uuid.UUID) -> None:
    response = await client.get("/admin/summary")
    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden"}


async def test_summary_functions_closed_to_shop_sessions(owner_engine: AsyncEngine) -> None:
    shop, *_ = await create_user(owner_engine)
    now = datetime.now(UTC)
    async with tenant_session(shop) as session:
        totals = (
            await session.execute(
                text("SELECT * FROM admin_summary_totals(:cs, :ce, :ps, :pe, :a7)"),
                {
                    "cs": now - timedelta(days=7),
                    "ce": now,
                    "ps": now - timedelta(days=14),
                    "pe": now - timedelta(days=7),
                    "a7": now - timedelta(days=7),
                },
            )
        ).all()
        daily = (
            await session.execute(
                text("SELECT * FROM admin_summary_daily(:cs, :ce, 'Asia/Almaty')"),
                {"cs": now - timedelta(days=7), "ce": now},
            )
        ).all()
    assert totals == []
    assert daily == []


@pytest.mark.parametrize(("days", "code"), [(0, 422), (1, 200), (90, 200), (91, 422)])
async def test_summary_days_bounds(
    client: AsyncClient, sender: FakeSender, days: int, code: int
) -> None:
    await login_admin(client, sender)
    response = await client.get("/admin/summary", params={"days": days})
    assert response.status_code == code


async def test_summary_aggregates_periods_and_excludes_internal_and_demo(
    client: AsyncClient,
    sender: FakeSender,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2025, 6, 20, 12, 0, tzinfo=UTC)
    monkeypatch.setattr("app.routers.admin.today", lambda zone: now.astimezone(zone).date())
    await login_admin(client, sender)
    baseline = (await client.get("/admin/summary", params={"days": 7})).json()["tenants"]

    try:
        price = await client.put("/admin/pricing", json={"kzt_per_usd": "500", "markup": "3"})
        assert price.status_code == 200

        shop1, *_ = await create_user(owner_engine, tenant_name="Магазин 1")
        shop2, *_ = await create_user(owner_engine, tenant_name="Магазин 2")
        shop3, *_ = await create_user(owner_engine, tenant_name="Магазин 3")
        async with owner_engine.begin() as conn:
            await conn.execute(
                text("UPDATE tenants SET status = 'active', created_at = :c WHERE id = :id"),
                {"id": shop1, "c": now - timedelta(days=2)},
            )
            await conn.execute(
                text("UPDATE tenants SET status = 'onboarding', created_at = :c WHERE id = :id"),
                {"id": shop2, "c": now - timedelta(days=9)},
            )
            await conn.execute(
                text("UPDATE tenants SET status = 'suspended', created_at = :c WHERE id = :id"),
                {"id": shop3, "c": now - timedelta(days=30)},
            )
            await conn.execute(
                text(
                    "INSERT INTO tenants (id, name, status) VALUES (:id, 'Цветы Пион', 'active') "
                    "ON CONFLICT DO NOTHING"
                ),
                {"id": DEMO_TENANT_ID},
            )

        cur_at = now - timedelta(days=1)
        prev_at = now - timedelta(days=9)
        conv1 = await dialog(owner_engine, shop1, cur_at, latency=None)
        conv2 = await dialog(owner_engine, shop2, prev_at, latency=None)
        demo_conv = await dialog(owner_engine, DEMO_TENANT_ID, cur_at, latency=None)

        async with tenant_session(shop1) as session:
            c_sandbox = Customer(tenant_id=shop1, channel="web", external_id="sandbox:1")
            session.add(c_sandbox)
            await session.flush()
            sandbox_conv = Conversation(
                tenant_id=shop1, customer_id=c_sandbox.id, sandbox=True, last_message_at=cur_at
            )
            session.add(sandbox_conv)
            await session.flush()
            session.add_all(
                [
                    LedgerEntry(tenant_id=shop1, type="topup", amount_kzt=5000, created_at=cur_at),
                    LedgerEntry(
                        tenant_id=shop1, type="charge", amount_kzt=-1000, created_at=cur_at
                    ),
                    Message(
                        tenant_id=shop1,
                        conversation_id=conv1,
                        role="customer",
                        content="hi",
                        created_at=cur_at,
                    ),
                    Message(
                        tenant_id=shop1,
                        conversation_id=conv1,
                        role="bot",
                        cost_usd=Decimal("0.200000"),
                        created_at=cur_at,
                    ),
                    Message(
                        tenant_id=shop1,
                        conversation_id=sandbox_conv.id,
                        role="customer",
                        content="test",
                        created_at=cur_at,
                    ),
                    Lead(tenant_id=shop1, conversation_id=conv1, status="new", created_at=cur_at),
                    Lead(
                        tenant_id=shop1,
                        conversation_id=conv1,
                        status="cancelled",
                        created_at=cur_at,
                    ),
                    Lead(
                        tenant_id=shop1,
                        conversation_id=sandbox_conv.id,
                        status="new",
                        created_at=cur_at,
                    ),
                ]
            )

        async with tenant_session(shop2) as session:
            session.add_all(
                [
                    LedgerEntry(tenant_id=shop2, type="topup", amount_kzt=2000, created_at=prev_at),
                    LedgerEntry(
                        tenant_id=shop2, type="charge", amount_kzt=-500, created_at=prev_at
                    ),
                    Message(
                        tenant_id=shop2,
                        conversation_id=conv2,
                        role="customer",
                        content="old",
                        created_at=prev_at,
                    ),
                    Message(
                        tenant_id=shop2,
                        conversation_id=conv2,
                        role="bot",
                        cost_usd=Decimal("0.100000"),
                        created_at=prev_at,
                    ),
                    Lead(tenant_id=shop2, conversation_id=conv2, status="done", created_at=prev_at),
                ]
            )

        async with tenant_session(DEMO_TENANT_ID) as session:
            session.add_all(
                [
                    LedgerEntry(
                        tenant_id=DEMO_TENANT_ID,
                        type="topup",
                        amount_kzt=99_000,
                        created_at=cur_at,
                    ),
                    LedgerEntry(
                        tenant_id=DEMO_TENANT_ID,
                        type="charge",
                        amount_kzt=-9_000,
                        created_at=cur_at,
                    ),
                    Message(
                        tenant_id=DEMO_TENANT_ID,
                        conversation_id=demo_conv,
                        role="customer",
                        created_at=cur_at,
                    ),
                    Message(
                        tenant_id=DEMO_TENANT_ID,
                        conversation_id=demo_conv,
                        role="bot",
                        cost_usd=Decimal("9.000000"),
                        created_at=cur_at,
                    ),
                ]
            )

        async with tenant_session(SATUSHY_TENANT_ID) as session:
            session.add(
                LedgerEntry(
                    tenant_id=SATUSHY_TENANT_ID,
                    type="topup",
                    amount_kzt=77_000,
                    created_at=cur_at,
                )
            )

        response = await client.get("/admin/summary", params={"days": 7})
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["days"] == 7
        assert data["date_from"] == "2025-06-14"
        assert data["date_to"] == "2025-06-20"
        assert data["kzt_per_usd"] == "500.0000"
        assert data["tenants"] == {
            "total": baseline["total"] + 3,
            "active": baseline["active"] + 1,
            "onboarding": baseline["onboarding"] + 1,
            "suspended": baseline["suspended"] + 1,
            "new": 1,
            "active_7d": 1,
        }
        assert data["current"] == {
            "new_tenants": 1,
            "topups_kzt": 5000,
            "charged_kzt": 1000,
            "cost_usd": "0.200000",
            "cost_kzt": 100,
            "margin_kzt": 900,
            "margin_usd": "1.800000",
            "dialogs": 1,
            "bot_replies": 1,
            "leads": 1,
        }
        assert data["previous"] == {
            "new_tenants": 1,
            "topups_kzt": 2000,
            "charged_kzt": 500,
            "cost_usd": "0.100000",
            "cost_kzt": 50,
            "margin_kzt": 450,
            "margin_usd": "0.900000",
            "dialogs": 1,
            "bot_replies": 1,
            "leads": 1,
        }
        assert len(data["daily"]) == 7
        active_day = next(d for d in data["daily"] if d["day"] == "2025-06-19")
        assert active_day == {
            "day": "2025-06-19",
            "topups_kzt": 5000,
            "charged_kzt": 1000,
            "cost_usd": "0.200000",
            "cost_kzt": 100,
            "margin_kzt": 900,
            "dialogs": 1,
            "bot_replies": 1,
            "leads": 1,
        }
        empty_days = [d for d in data["daily"] if d["day"] != "2025-06-19"]
        assert len(empty_days) == 6
        assert all(
            d["charged_kzt"] == 0 and d["cost_kzt"] == 0 and d["dialogs"] == 0 for d in empty_days
        )
    finally:
        async with owner_engine.begin() as conn:
            await conn.execute(
                text("DELETE FROM pricing_settings WHERE tenant_id = :t"),
                {"t": SATUSHY_TENANT_ID},
            )
