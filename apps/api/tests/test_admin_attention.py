import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import tenant_session
from app.models import Channel, Conversation, Customer, LeadWebhook, LedgerEntry
from app.seed import DEMO_TENANT_ID
from tests.analytics_helpers import dialog
from tests.billing_helpers import login_admin
from tests.conftest import FakeSender, create_user


async def test_owner_cannot_read_attention(client: AsyncClient, owner: uuid.UUID) -> None:
    response = await client.get("/admin/attention")
    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden"}


async def test_attention_function_closed_to_shop_sessions(owner_engine: AsyncEngine) -> None:
    shop, *_ = await create_user(owner_engine)
    async with tenant_session(shop) as session:
        rows = (await session.execute(text("SELECT * FROM admin_attention_tenants(50)"))).all()
    assert rows == []


async def test_attention_reasons_priority_and_exclusions(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine
) -> None:
    await login_admin(client, sender)
    now = datetime.now(UTC)
    old = now - timedelta(days=4)

    empty_shop, *_ = await create_user(owner_engine, tenant_name="Пустой баланс")
    low_shop, *_ = await create_user(owner_engine, tenant_name="Мало средств")
    err_shop, *_ = await create_user(owner_engine, tenant_name="Ошибка канала")
    no_ch_shop, *_ = await create_user(owner_engine, tenant_name="Без канала")
    quiet_shop, *_ = await create_user(owner_engine, tenant_name="Тихий")
    stuck_shop, *_ = await create_user(owner_engine, tenant_name="Застрял")
    webhook_shop, *_ = await create_user(owner_engine, tenant_name="Сломан вебхук")
    healthy_shop, *_ = await create_user(owner_engine, tenant_name="Здоровый")
    suspended_shop, *_ = await create_user(owner_engine, tenant_name="Заблокирован")

    async with owner_engine.begin() as conn:
        for tid in (
            empty_shop,
            low_shop,
            err_shop,
            no_ch_shop,
            quiet_shop,
            webhook_shop,
            healthy_shop,
        ):
            await conn.execute(
                text("UPDATE tenants SET status = 'active' WHERE id = :id"), {"id": tid}
            )
        await conn.execute(
            text("UPDATE tenants SET created_at = :c WHERE id = :id"), {"id": stuck_shop, "c": old}
        )
        await conn.execute(
            text("UPDATE tenants SET status = 'suspended' WHERE id = :id"), {"id": suspended_shop}
        )
        await conn.execute(
            text(
                "INSERT INTO tenants (id, name, status) VALUES (:id, 'Цветы Пион', 'active') "
                "ON CONFLICT DO NOTHING"
            ),
            {"id": DEMO_TENANT_ID},
        )

    for tid in (low_shop, err_shop, no_ch_shop, quiet_shop, webhook_shop, healthy_shop):
        async with tenant_session(tid) as session:
            session.add(LedgerEntry(tenant_id=tid, type="topup", amount_kzt=10_000))

    async with tenant_session(low_shop) as session:
        session.add(LedgerEntry(tenant_id=low_shop, type="charge", amount_kzt=-8_000))
        session.add(Channel(tenant_id=low_shop, type="telegram", status="active"))

    async with tenant_session(err_shop) as session:
        session.add(
            Channel(tenant_id=err_shop, type="telegram", status="error", last_error="token_revoked")
        )

    async with tenant_session(quiet_shop) as session:
        session.add(Channel(tenant_id=quiet_shop, type="telegram", status="active"))
    quiet_conv = await dialog(owner_engine, quiet_shop, old, latency=None)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE conversations SET last_message_at = :m WHERE id = :c"),
            {"m": old, "c": quiet_conv},
        )

    async with tenant_session(webhook_shop) as session:
        session.add(Channel(tenant_id=webhook_shop, type="telegram", status="active"))
        session.add(
            LeadWebhook(
                tenant_id=webhook_shop,
                url="https://crm.example/hook",
                secret_enc=b"x",
                events=["lead.created"],
                is_active=False,
                consecutive_failures=20,
            )
        )

    async with tenant_session(healthy_shop) as session:
        session.add(Channel(tenant_id=healthy_shop, type="telegram", status="active"))
        c_sandbox = Customer(tenant_id=healthy_shop, channel="web", external_id="sandbox:h")
        session.add(c_sandbox)
        await session.flush()
        session.add(
            Conversation(
                tenant_id=healthy_shop,
                customer_id=c_sandbox.id,
                sandbox=True,
                last_message_at=old,
            )
        )
    healthy_conv = await dialog(owner_engine, healthy_shop, now - timedelta(hours=1), latency=None)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE conversations SET last_message_at = :m WHERE id = :c"),
            {"m": now - timedelta(hours=1), "c": healthy_conv},
        )

    async with tenant_session(empty_shop) as session:
        session.add(Channel(tenant_id=empty_shop, type="telegram", status="active"))

    response = await client.get("/admin/attention")
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    by_id = {item["tenant_id"]: item for item in items}

    assert str(healthy_shop) not in by_id
    assert str(suspended_shop) not in by_id
    assert str(DEMO_TENANT_ID) not in by_id

    assert by_id[str(empty_shop)]["reasons"] == ["balance_empty"]
    assert by_id[str(err_shop)]["reasons"] == ["channel_error", "no_channel"]
    assert by_id[str(no_ch_shop)]["reasons"] == ["no_channel"]
    assert by_id[str(low_shop)]["reasons"] == ["balance_low"]
    assert by_id[str(webhook_shop)]["reasons"] == ["webhook_disabled"]
    assert by_id[str(stuck_shop)]["reasons"] == ["onboarding_stuck"]
    assert by_id[str(quiet_shop)]["reasons"] == ["quiet"]

    order = [item["tenant_id"] for item in items]
    expected_suborder = [
        str(empty_shop),
        str(err_shop),
        str(no_ch_shop),
        str(low_shop),
        str(webhook_shop),
        str(stuck_shop),
        str(quiet_shop),
    ]
    positions = [order.index(tid) for tid in expected_suborder]
    assert positions == sorted(positions)


async def test_attention_capped_at_50(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine
) -> None:
    await login_admin(client, sender)
    async with owner_engine.begin() as conn:
        for i in range(55):
            await conn.execute(
                text("INSERT INTO tenants (name, status) VALUES (:n, 'active')"),
                {"n": f"Магазин-лимит-{i}"},
            )

    response = await client.get("/admin/attention")
    assert response.status_code == 200
    assert len(response.json()["items"]) == 50
