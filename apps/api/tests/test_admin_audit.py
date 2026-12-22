import uuid

from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.auth.identity import IdentityIn
from app.cli import create_admin
from app.db.session import tenant_session
from app.models import AuditLog
from tests.conftest import FakeSender, create_user


async def test_owner_cannot_read_audit(client: AsyncClient, owner: uuid.UUID) -> None:
    response = await client.get("/admin/audit")
    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden"}


async def test_audit_function_closed_to_shop_sessions(owner_engine: AsyncEngine) -> None:
    shop, *_ = await create_user(owner_engine)
    async with tenant_session(shop) as session:
        rows = (await session.execute(text("SELECT * FROM admin_audit_log(25, NULL)"))).all()
    assert rows == []


async def test_audit_pagination_actor_and_safe_details(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine
) -> None:
    email = f"admin-{uuid.uuid4().hex}@satushy.kz"
    admin_id = await create_admin(IdentityIn(email=email), name="Айгерим")
    await client.post("/auth/request-code", json={"email": email})
    verify = await client.post("/auth/verify", json={"email": email, "code": sender.codes[email]})
    assert verify.status_code == 200

    shop_a, *_ = await create_user(owner_engine, tenant_name="Магазин Альфа")
    shop_b, *_ = await create_user(owner_engine, tenant_name="Магазин Бета")

    topup = await client.post(
        f"/admin/tenants/{shop_a}/topup", json={"amount_kzt": 1500, "provider": "kaspi"}
    )
    assert topup.status_code == 201
    suspend = await client.put(f"/admin/tenants/{shop_b}/status", json={"status": "suspended"})
    assert suspend.status_code == 200

    async with tenant_session(shop_a) as session:
        session.add(
            AuditLog(
                tenant_id=shop_a,
                actor_id=admin_id,
                action="custom.action",
                details={
                    "rows": 3,
                    "customer_phone": "+77015554433",
                    "customer_name": "Секрет",
                },
            )
        )

    page1 = await client.get("/admin/audit", params={"limit": 2})
    assert page1.status_code == 200, page1.text
    body1 = page1.json()
    assert len(body1["items"]) == 2
    assert body1["next_before"] == body1["items"][1]["id"]

    first = body1["items"][0]
    assert first["action"] == "custom.action"
    assert first["tenant_name"] == "Магазин Альфа"
    assert first["actor_name"] == "Айгерим"
    assert first["actor_email"] == email
    assert first["details"] == {"rows": 3}

    second = body1["items"][1]
    assert second["action"] == "tenant.suspended"
    assert second["tenant_name"] == "Магазин Бета"
    assert second["details"] == {}

    page2 = await client.get("/admin/audit", params={"limit": 2, "before": body1["next_before"]})
    assert page2.status_code == 200
    body2 = page2.json()
    third = body2["items"][0]
    assert third["action"] == "billing.topup"
    assert third["tenant_name"] == "Магазин Альфа"
    assert third["details"] == {"amount_kzt": 1500, "invoice_no": None}

    missing_cursor = await client.get("/admin/audit", params={"before": str(uuid.uuid4())})
    assert missing_cursor.status_code == 200
    assert missing_cursor.json() == {"items": [], "next_before": None}
