import uuid

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import tenant_session
from app.models import Campaign, CampaignRecipient, Customer
from tests.conftest import create_user


async def test_campaigns_rls_isolates_tenants(owner_engine: AsyncEngine) -> None:
    shop_a, _, _ = await create_user(owner_engine, tenant_name="Магазин А")
    shop_b, _, _ = await create_user(owner_engine, tenant_name="Магазин Б")

    async with tenant_session(shop_a) as session:
        campaign_a = Campaign(tenant_id=shop_a, name="Весна", body="Новые букеты")
        customer_a = Customer(tenant_id=shop_a, channel="telegram", external_id="tg-a")
        session.add_all([campaign_a, customer_a])
        await session.flush()
        recipient_a = CampaignRecipient(
            tenant_id=shop_a, campaign_id=campaign_a.id, customer_id=customer_a.id
        )
        session.add(recipient_a)
        await session.flush()
        campaign_a_id = campaign_a.id
        recipient_a_id = recipient_a.id

    async with tenant_session(shop_b) as session:
        assert await session.get(Campaign, campaign_a_id) is None
        assert await session.get(CampaignRecipient, recipient_a_id) is None
        assert list(await session.scalars(select(Campaign))) == []
        assert list(await session.scalars(select(CampaignRecipient))) == []

    with pytest.raises(DBAPIError, match="row-level security"):
        async with tenant_session(shop_b) as session:
            await session.execute(
                text("INSERT INTO campaigns (tenant_id, name, body) VALUES (:t, 'Чужой', 'Текст')"),
                {"t": shop_a},
            )


async def test_campaign_recipient_unique_per_campaign_and_customer(
    owner_engine: AsyncEngine,
) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    async with tenant_session(tenant_id) as session:
        campaign = Campaign(tenant_id=tenant_id, name="Акция", body="Текст")
        customer = Customer(tenant_id=tenant_id, channel="telegram", external_id=str(uuid.uuid4()))
        session.add_all([campaign, customer])
        await session.flush()
        session.add(
            CampaignRecipient(tenant_id=tenant_id, campaign_id=campaign.id, customer_id=customer.id)
        )
        await session.flush()
        session.add(
            CampaignRecipient(tenant_id=tenant_id, campaign_id=campaign.id, customer_id=customer.id)
        )
        with pytest.raises(IntegrityError):
            await session.flush()


async def test_customer_marketing_opt_out_defaults_false(owner_engine: AsyncEngine) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    async with tenant_session(tenant_id) as session:
        customer = Customer(tenant_id=tenant_id, channel="telegram", external_id=str(uuid.uuid4()))
        session.add(customer)
        await session.flush()
        await session.refresh(customer)
        assert customer.marketing_opt_out is False
        assert customer.marketing_opt_out_at is None
