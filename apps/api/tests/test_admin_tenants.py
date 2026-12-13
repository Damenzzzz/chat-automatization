import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.auth.identity import IdentityIn
from app.billing.ledger import get_balance
from app.cli import SATUSHY_TENANT_ID, create_admin
from app.db.session import tenant_session
from app.models import LedgerEntry
from tests.conftest import FakeSender, create_user, login, random_phone


async def test_owner_cannot_list_tenants(client: AsyncClient, owner: uuid.UUID) -> None:
    assert (await client.get("/admin/tenants")).status_code == 403


async def test_admin_lists_tenants_with_balances_and_search(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine
) -> None:
    phone = random_phone()
    await create_admin(IdentityIn(phone=phone))
    await login(client, sender, phone)
    prefix = f"Лавка-{uuid.uuid4().hex}"
    first, *_ = await create_user(owner_engine, tenant_name=f"{prefix} %")
    second, *_ = await create_user(owner_engine, tenant_name=f"{prefix} Север")
    now = datetime.now(UTC)
    old = now - timedelta(days=31)
    async with tenant_session(first) as session:
        session.add_all(
            [
                LedgerEntry(tenant_id=first, type="topup", amount_kzt=500, created_at=old),
                LedgerEntry(tenant_id=first, type="topup", amount_kzt=700, created_at=now),
                LedgerEntry(tenant_id=first, type="charge", amount_kzt=-30, created_at=old),
                LedgerEntry(tenant_id=first, type="charge", amount_kzt=-40, created_at=now),
                LedgerEntry(tenant_id=first, type="refund", amount_kzt=10, created_at=now),
            ]
        )
        await session.flush()
        balance = await get_balance(session)

    response = await client.get("/admin/tenants", params={"q": prefix.upper(), "limit": 1})
    assert response.status_code == 200
    page = response.json()
    assert page["next_offset"] == 1
    assert page["items"][0]["id"] == str(second)
    assert page["items"][0]["balance_kzt"] == page["items"][0]["spent_30d_kzt"] == 0
    assert page["items"][0]["last_topup_at"] is None

    response = await client.get(
        "/admin/tenants", params={"q": prefix, "limit": 1, "offset": page["next_offset"]}
    )
    page = response.json()
    assert page["next_offset"] is None
    assert len(page["items"]) == 1
    row = page["items"][0]
    assert row["id"] == str(first)
    assert row["name"] == f"{prefix} %"
    assert row["status"] == "onboarding"
    assert datetime.fromisoformat(row["created_at"]) <= now
    assert row["balance_kzt"] == balance == 1_140
    assert row["spent_30d_kzt"] == 40
    assert datetime.fromisoformat(row["last_topup_at"]) == now

    assert (await client.get("/admin/tenants", params={"q": f"{prefix} %"})).json()["items"] == [
        row
    ]
    internal = (await client.get("/admin/tenants", params={"q": "Satushy"})).json()
    assert str(SATUSHY_TENANT_ID) not in {item["id"] for item in internal["items"]}


async def test_tenant_list_is_closed_to_shop_sessions(owner_engine: AsyncEngine) -> None:
    shop, *_ = await create_user(owner_engine, tenant_name=f"Лавка-{uuid.uuid4().hex}")
    query = text("SELECT id FROM admin_list_tenants('', 100, 0)")
    async with tenant_session(shop) as session:
        assert (await session.execute(query)).all() == []
    async with tenant_session(SATUSHY_TENANT_ID) as session:
        assert shop in {row.id for row in await session.execute(query)}
