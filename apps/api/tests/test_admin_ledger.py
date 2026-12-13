import uuid

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from app.auth.identity import IdentityIn
from app.cli import create_admin
from app.db.session import tenant_session
from app.models import LedgerEntry, Payment
from tests.conftest import FakeSender, create_user, login, random_phone


async def test_owner_cannot_read_admin_ledger(client: AsyncClient, owner: uuid.UUID) -> None:
    assert (await client.get(f"/admin/tenants/{owner}/ledger")).status_code == 403


async def test_admin_reads_ledger_with_payment_details(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine
) -> None:
    shop, *_ = await create_user(owner_engine)
    other, *_ = await create_user(owner_engine)
    phone = random_phone()
    await create_admin(IdentityIn(phone=phone))
    await login(client, sender, phone)
    invoice_no = f"SAT-{uuid.uuid4()}"
    async with tenant_session(shop) as session:
        session.add(
            Payment(tenant_id=shop, provider="invoice", amount_kzt=4_000, invoice_no=invoice_no)
        )
    response = await client.post(
        f"/admin/tenants/{shop}/topup", json={"invoice_no": invoice_no, "comment": "Банк принял"}
    )
    assert response.status_code == 201
    async with tenant_session(shop) as session:
        session.add(
            LedgerEntry(
                tenant_id=shop,
                type="charge",
                amount_kzt=-75,
            )
        )
    response = await client.post(f"/admin/tenants/{other}/topup", json={"amount_kzt": 23_000})
    assert response.status_code == 201

    url = f"/admin/tenants/{shop}/ledger"
    response = await client.get(url, params={"limit": 1})
    assert response.status_code == 200
    page = response.json()
    charge = page["items"][0]
    assert charge["type"] == "charge"
    assert charge["amount_kzt"] == -75
    assert charge["comment"] is charge["provider"] is charge["invoice_no"] is None
    assert charge["id"] == page["next_before"]

    response = await client.get(url, params={"before": page["next_before"]})
    assert response.status_code == 200
    last = response.json()
    assert last["next_before"] is None
    assert len(last["items"]) == 1
    topup = last["items"][0]
    assert topup["type"] == "topup"
    assert topup["amount_kzt"] == 4_000
    assert topup["invoice_no"] == invoice_no
    assert topup["provider"] == "invoice"
    assert topup["comment"] == "Банк принял"
    assert (await client.get(f"/admin/tenants/{uuid.uuid4()}/ledger")).status_code == 404

    assert (await client.post(f"/admin/impersonate/{shop}")).status_code == 200
    assert (await client.get("/admin/tenants")).status_code == 403
    assert (await client.get(url)).status_code == 403
    assert (await client.get("/billing/ledger")).status_code == 200
