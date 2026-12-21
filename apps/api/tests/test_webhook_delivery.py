import json
import secrets
import uuid
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from arq import Retry
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.crypto import encrypt_json
from app.db.session import tenant_session
from app.integrations import delivery
from app.integrations.transport import DeliveryResult, post_webhook
from app.models import Lead, LeadWebhook, Notification, WebhookDelivery
from tests.agent_helpers import make_conversation
from tests.conftest import create_user, random_phone


@pytest.fixture
async def lead_shop(owner_engine: AsyncEngine) -> tuple[uuid.UUID, uuid.UUID]:
    tenant, _, _ = await create_user(owner_engine)
    _, conversation = await make_conversation(owner_engine, tenant)
    async with tenant_session(tenant) as db:
        lead = Lead(
            tenant_id=tenant,
            conversation_id=conversation,
            contact_name="Алия",
            contact_phone=random_phone(),
            address="Адрес покупателя",
            comment="Комментарий покупателя",
            total_kzt=3600,
            items=[{"sku": "PN001", "qty": 2, "price": 1800}],
        )
        db.add_all(
            [
                lead,
                LeadWebhook(
                    tenant_id=tenant,
                    url="https://1.1.1.1/hook",
                    secret_enc=encrypt_json({"secret": secrets.token_urlsafe(32)}),
                    is_active=True,
                    events=["lead.created", "lead.status_changed"],
                ),
            ]
        )
        await db.flush()
    return tenant, lead.id


@pytest.fixture
def replies(monkeypatch: pytest.MonkeyPatch) -> tuple[list[int], list[httpx.Request]]:
    statuses: list[int] = []
    requests: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(statuses.pop(0))

    async def post(
        url: str, secret: str, event: str, delivery_id: uuid.UUID, timestamp: str, body: bytes
    ) -> DeliveryResult:
        return await post_webhook(
            url, secret, event, delivery_id, timestamp, body, transport=httpx.MockTransport(handle)
        )

    monkeypatch.setattr(delivery, "post_webhook", post)
    return statuses, requests


async def test_retry_payload_and_successful_delivery_dedup(
    lead_shop: tuple[uuid.UUID, uuid.UUID], replies: tuple[list[int], list[httpx.Request]]
) -> None:
    tenant, lead = lead_shop
    status, requests = replies
    status.extend([500, 204])
    event_id = str(uuid.uuid4())
    with pytest.raises(Retry):
        await delivery.deliver_lead_webhook({}, str(tenant), "lead.created", str(lead), event_id)
    await delivery.deliver_lead_webhook(
        {"job_try": 2}, str(tenant), "lead.created", str(lead), event_id
    )
    await delivery.deliver_lead_webhook(
        {"job_try": 3}, str(tenant), "lead.created", str(lead), event_id
    )
    assert len(requests) == 2
    body = json.loads(requests[1].content)
    assert body["id"] == event_id
    assert body["event"] == "lead.created"
    assert body["shop"] == {"id": str(tenant), "name": "Тестовый магазин"}
    assert body["occurred_at"] == body["lead"]["created_at"]
    assert body["lead"]["id"] == str(lead)
    assert body["lead"]["status"] == "new"
    assert body["lead"]["items"] == [{"sku": "PN001", "qty": 2, "price": 1800}]
    assert type(body["lead"]["total_kzt"]) is int
    assert body["lead"]["total_kzt"] == 3600
    assert body["lead"]["contact_name"] == "Алия"
    assert body["lead"]["contact_phone"].startswith("+7")
    assert body["lead"]["address"] == "Адрес покупателя"
    assert body["lead"]["comment"] == "Комментарий покупателя"
    assert body["lead"]["channel"] == "web"
    assert body["lead"]["updated_at"]
    async with tenant_session(tenant) as db:
        rows = await db.scalars(select(WebhookDelivery).order_by(WebhookDelivery.attempt))
        assert [(row.attempt, row.success, row.failure) for row in rows] == [
            (1, False, "webhook_http_error"),
            (2, True, None),
        ]
        config = await delivery.webhook_config(db)
        assert config is not None and config.last_success and config.consecutive_failures == 0


async def test_disables_after_twenty_failed_attempts(
    lead_shop: tuple[uuid.UUID, uuid.UUID], replies: tuple[list[int], list[httpx.Request]]
) -> None:
    tenant, lead = lead_shop
    statuses, requests = replies
    statuses.extend([503] * 20)
    for _ in range(4):
        event_id = str(uuid.uuid4())
        for idx in range(1, 6):
            with pytest.raises(Retry) if idx < 5 else nullcontext():
                await delivery.deliver_lead_webhook(
                    {"job_try": idx}, str(tenant), "lead.status_changed", str(lead), event_id
                )
    await delivery.deliver_lead_webhook(
        {}, str(tenant), "lead.status_changed", str(lead), str(uuid.uuid4())
    )
    assert len(requests) == 20
    async with tenant_session(tenant) as db:
        config = await delivery.webhook_config(db)
        assert config is not None and not config.is_active and config.consecutive_failures == 20
        notices = list(await db.scalars(select(Notification)))
        assert [notice.kind for notice in notices] == ["lead_webhook_disabled"]


async def test_journal_keeps_only_recent_deliveries(
    lead_shop: tuple[uuid.UUID, uuid.UUID], replies: tuple[list[int], list[httpx.Request]]
) -> None:
    tenant, lead = lead_shop
    statuses, _ = replies
    statuses.append(204)
    now = datetime.now(UTC)
    async with tenant_session(tenant) as db:
        for age in (delivery.JOURNAL_KEEP + timedelta(days=1), timedelta(days=1)):
            db.add(
                WebhookDelivery(
                    tenant_id=tenant,
                    delivery_id=uuid.uuid4(),
                    event="lead.created",
                    lead_id=lead,
                    attempt=1,
                    status_code=204,
                    success=True,
                    created_at=now - age,
                )
            )
    await delivery.deliver_lead_webhook(
        {}, str(tenant), "lead.created", str(lead), str(uuid.uuid4())
    )
    async with tenant_session(tenant) as db:
        rows = list(await db.scalars(select(WebhookDelivery)))
        assert len(rows) == 2
        assert all(row.created_at > now - delivery.JOURNAL_KEEP for row in rows)
