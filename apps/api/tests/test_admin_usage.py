import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import get_settings
from app.db.session import tenant_session
from app.models import LedgerEntry, Message, Tenant
from tests.analytics_helpers import dialog
from tests.billing_helpers import login_admin
from tests.conftest import FakeSender, create_user


@pytest.fixture
async def admin_shop(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine
) -> uuid.UUID:
    tenant_id, *_ = await create_user(owner_engine)
    await login_admin(client, sender)
    return tenant_id


async def test_owner_cannot_read_usage(client: AsyncClient, owner: uuid.UUID) -> None:
    response = await client.get(f"/admin/tenants/{owner}/usage")

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden"}


async def test_missing_tenant_returns_404(client: AsyncClient, admin_shop: uuid.UUID) -> None:
    response = await client.get(f"/admin/tenants/{uuid.uuid4()}/usage")

    assert response.status_code == 404
    assert response.json() == {"detail": "tenant_not_found"}


async def test_usage_for_empty_tenant(client: AsyncClient, admin_shop: uuid.UUID) -> None:
    response = await client.get(f"/admin/tenants/{admin_shop}/usage")

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["timezone"] == get_settings().analytics_timezone
    assert (date.fromisoformat(data["date_to"]) - date.fromisoformat(data["date_from"])).days == 29
    assert data["items"] == []
    assert data["total"] == {
        "paid_replies": 0,
        "charged_kzt": 0,
        "bot_replies": 0,
        "uncharged_replies": 0,
        "cost_usd": "0",
        "tokens_in": 0,
        "tokens_out": 0,
        "cached_tokens": 0,
        "model_calls": 0,
        "cost_kzt": 0,
        "margin_kzt": 0,
        "margin_pct": None,
        "average_reply_kzt": None,
        "uncharged_pct": None,
    }


@pytest.mark.parametrize(("days", "status"), [(0, 422), (1, 200), (90, 200), (91, 422)])
async def test_usage_days_bounds(
    client: AsyncClient, admin_shop: uuid.UUID, days: int, status: int
) -> None:
    response = await client.get(f"/admin/tenants/{admin_shop}/usage", params={"days": days})

    assert response.status_code == status


async def test_usage_by_local_day_and_without_charges(
    client: AsyncClient,
    admin_shop: uuid.UUID,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 12, 12, 18, 30, tzinfo=UTC)
    before_midnight = datetime(2026, 12, 12, 17, 59, 59, tzinfo=UTC)
    midnight = datetime(2026, 12, 12, 18, tzinfo=UTC)
    outside_window = datetime(2026, 12, 11, 17, 59, 59, tzinfo=UTC)
    monkeypatch.setattr("app.routers.admin.today", lambda zone: now.astimezone(zone).date())
    conversation_id = await dialog(owner_engine, admin_shop, before_midnight, latency=None)

    def reply(at: datetime, usd: str, calls: int, *, delivered: bool = True) -> Message:
        return Message(
            tenant_id=admin_shop,
            conversation_id=conversation_id,
            created_at=at,
            role="bot",
            cost_usd=Decimal(usd),
            tokens_in=100 * calls,
            tokens_out=50 * calls,
            cached_tokens=10 * calls,
            trace={"llm_calls": [{}] * calls, "steps": [{"node": "send", "delivered": delivered}]},
        )

    async with tenant_session(admin_shop) as session:
        tenant = await session.get(Tenant, admin_shop)
        assert tenant is not None
        tenant.timezone = "Asia/Bishkek"
        early = reply(before_midnight, "0.002000", 1)
        late = reply(midnight, "0.003000", 2)
        failed = reply(midnight, "0.001000", 1, delivered=False)
        template = reply(midnight, "0.000000", 0)
        session.add_all([early, late, failed, template, reply(outside_window, "50.123456", 5)])
        await session.flush()
        for message, amount in ((early, -12), (late, -9), (failed, 0)):
            session.add(
                LedgerEntry(
                    tenant_id=admin_shop,
                    type="charge",
                    message_id=message.id,
                    amount_kzt=amount,
                    cost_usd=message.cost_usd,
                    created_at=message.created_at,
                )
            )

    other, *_ = await create_user(owner_engine)
    async with tenant_session(other) as session:
        session.add(LedgerEntry(tenant_id=other, type="charge", amount_kzt=-123, created_at=now))

    price = await client.put(
        f"/admin/tenants/{admin_shop}/pricing", json={"kzt_per_usd": "400.12", "markup": "7"}
    )
    assert price.status_code == 200, price.text
    response = await client.get(f"/admin/tenants/{admin_shop}/usage", params={"days": 2})

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["timezone"] == "Asia/Bishkek"
    assert data["date_from"] == "2026-12-12"
    assert data["date_to"] == "2026-12-13"
    assert data["items"] == [
        {
            "day": "2026-12-13",
            "paid_replies": 1,
            "charged_kzt": 9,
            "bot_replies": 3,
            "uncharged_replies": 2,
            "cost_usd": "0.004000",
            "tokens_in": 300,
            "tokens_out": 150,
            "cached_tokens": 30,
            "model_calls": 3,
        },
        {
            "day": "2026-12-12",
            "paid_replies": 1,
            "charged_kzt": 12,
            "bot_replies": 1,
            "uncharged_replies": 0,
            "cost_usd": "0.002000",
            "tokens_in": 100,
            "tokens_out": 50,
            "cached_tokens": 10,
            "model_calls": 1,
        },
    ]
    assert data["total"] == {
        "paid_replies": 2,
        "charged_kzt": 21,
        "bot_replies": 4,
        "uncharged_replies": 2,
        "cost_usd": "0.006000",
        "tokens_in": 400,
        "tokens_out": 200,
        "cached_tokens": 40,
        "model_calls": 4,
        "cost_kzt": 3,
        "margin_kzt": 18,
        "margin_pct": "85.71",
        "average_reply_kzt": 10,
        "uncharged_pct": "50.00",
    }


async def test_unknown_shop_timezone_falls_back(client: AsyncClient, admin_shop: uuid.UUID) -> None:
    async with tenant_session(admin_shop) as session:
        tenant = await session.get(Tenant, admin_shop)
        assert tenant is not None
        tenant.timezone = "Mars/Olympus"

    response = await client.get(f"/admin/tenants/{admin_shop}/usage")

    assert response.status_code == 200, response.text
    assert response.json()["timezone"] == get_settings().analytics_timezone
