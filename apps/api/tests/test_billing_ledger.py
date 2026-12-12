import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import tenant_session
from app.models import LedgerEntry, Payment
from tests.conftest import FakeSender, create_user, login


async def test_owner_ledger_is_tenant_scoped_and_pages_equal_timestamps(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine
) -> None:
    ours, _, our_phone = await create_user(owner_engine)
    other, _, other_phone = await create_user(owner_engine)
    now = datetime.now(UTC)
    invoice_no = f"SAT-{uuid.uuid4()}"
    async with tenant_session(ours) as session:
        payment = Payment(
            tenant_id=ours, provider="invoice", amount_kzt=100, status="paid", invoice_no=invoice_no
        )
        session.add(payment)
        await session.flush()
        session.add_all(
            [
                LedgerEntry(
                    tenant_id=ours,
                    type="topup",
                    amount_kzt=100,
                    created_at=now - timedelta(days=1),
                    payment_id=payment.id,
                    comment="Внутреннее примечание",
                ),
                LedgerEntry(
                    tenant_id=ours,
                    type="charge",
                    amount_kzt=-20,
                    created_at=now,
                    model="internal-model",
                    cost_usd=Decimal("0.01"),
                ),
                LedgerEntry(tenant_id=ours, type="refund", amount_kzt=8, created_at=now),
            ]
        )
    async with tenant_session(other) as session:
        session.add_all(
            [
                LedgerEntry(tenant_id=other, type="topup", amount_kzt=999, created_at=now),
                LedgerEntry(tenant_id=other, type="charge", amount_kzt=-50, created_at=now),
            ]
        )

    await login(client, sender, other_phone)
    response = await client.get("/billing/ledger", params={"limit": 1})
    assert response.status_code == 200
    foreign_cursor = response.json()["next_before"]
    assert foreign_cursor is not None

    await login(client, sender, our_phone)
    response = await client.get("/billing/ledger", params={"limit": 1})
    assert response.status_code == 200
    page = response.json()
    assert len(page["items"]) == 1
    next_page = await client.get(
        "/billing/ledger", params={"limit": 1, "before": page["next_before"]}
    )
    assert next_page.status_code == 200
    second = next_page.json()
    assert len(second["items"]) == 1
    last_page = await client.get("/billing/ledger", params={"before": second["next_before"]})
    assert last_page.status_code == 200
    last = last_page.json()
    assert last["next_before"] is None
    assert len(last["items"]) == 1
    assert last["items"][0]["invoice_no"] == invoice_no
    history = page["items"] + second["items"] + last["items"]
    assert all(set(row) == {"created_at", "type", "amount_kzt", "invoice_no"} for row in history)
    assert {row["amount_kzt"] for row in history} == {100, -20, 8}
    assert (
        sum(row["amount_kzt"] for row in history)
        == (await client.get("/balance")).json()["balance_kzt"]
    )
    foreign = await client.get("/billing/ledger", params={"before": foreign_cursor})
    assert foreign.status_code == 200
    assert foreign.json() == {"items": [], "next_before": None}


async def test_manager_cannot_read_billing_ledger(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine
) -> None:
    *_, phone = await create_user(owner_engine, role="manager")
    await login(client, sender, phone)
    assert (await client.get("/billing/ledger")).status_code == 403
