import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from arq import Retry
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import CryptoError, decrypt_json
from app.db.session import tenant_session
from app.integrations.transport import DeliveryResult, post_webhook
from app.models import Conversation, Customer, Lead, LeadWebhook, Notification, Tenant
from app.models import WebhookDelivery as Delivery
from app.seed import DEMO_TENANT_ID

LeadEvent = Literal["lead.created", "lead.status_changed"]
WebhookEvent = Literal["lead.created", "lead.status_changed", "ping"]
DELIVER_WEBHOOK = "deliver_lead_webhook"
RETRY_DELAYS = (5, 30, 120, 600)
MAX_ATTEMPTS = len(RETRY_DELAYS) + 1
DISABLE_AFTER = 20
JOURNAL_KEEP = timedelta(days=30)
DISABLED_MESSAGE = (
    "Вебхук о заявках отключён после повторных сбоев. "
    "Проверьте адрес в разделе «Интеграции» и включите его снова."
)


async def webhook_config(db: AsyncSession, *, lock: bool = False) -> LeadWebhook | None:
    query = select(LeadWebhook)
    if lock:
        query = query.with_for_update()
    return await db.scalar(query)


async def build_payload(
    db: AsyncSession,
    tenant_id: uuid.UUID,
    event: WebhookEvent,
    lead_id: uuid.UUID | None,
    delivery_id: uuid.UUID,
    now: datetime,
) -> bytes | None:
    shop = await db.get(Tenant, tenant_id)
    if shop is None or shop.status == "suspended" or tenant_id == DEMO_TENANT_ID:
        return None
    occurred_at = now
    lead_data = None
    if lead_id is not None:
        row = (
            await db.execute(
                select(Lead, Customer.channel)
                .join(Conversation, Conversation.id == Lead.conversation_id)
                .outerjoin(Customer, Customer.id == Conversation.customer_id)
                .where(Lead.id == lead_id, ~Conversation.sandbox)
            )
        ).one_or_none()
        if row is None:
            return None
        lead, channel = row
        occurred_at = lead.created_at if event == "lead.created" else lead.updated_at
        lead_data = {
            "id": str(lead.id),
            "status": lead.status,
            "items": lead.items,
            "total_kzt": lead.total_kzt,
            "contact_name": lead.contact_name,
            "contact_phone": lead.contact_phone,
            "address": lead.address,
            "comment": lead.comment,
            "channel": channel,
            "delivery_at": lead.delivery_at.isoformat() if lead.delivery_at else None,
            "delivery_note": lead.delivery_note,
            "created_at": lead.created_at.isoformat(),
            "updated_at": lead.updated_at.isoformat(),
        }
    return json.dumps(
        {
            "id": str(delivery_id),
            "event": event,
            "occurred_at": occurred_at.isoformat(),
            "shop": {"id": str(shop.id), "name": shop.name},
            "lead": lead_data,
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode()


async def deliver_attempt(
    db: AsyncSession,
    config: LeadWebhook,
    event: WebhookEvent,
    lead_id: uuid.UUID | None,
    delivery_id: uuid.UUID,
    attempt: int,
) -> DeliveryResult | None:
    now = datetime.now(UTC)
    body = await build_payload(db, config.tenant_id, event, lead_id, delivery_id, now)
    if body is None:
        return None
    try:
        secret = str(decrypt_json(config.secret_enc)["secret"])
    except (CryptoError, KeyError):
        result = DeliveryResult(None, "encryption_not_configured")
    else:
        result = await post_webhook(
            config.url, secret, event, delivery_id, str(int(now.timestamp())), body
        )

    finished_at = datetime.now(UTC)
    db.add(
        Delivery(
            tenant_id=config.tenant_id,
            delivery_id=delivery_id,
            event=event,
            lead_id=lead_id,
            attempt=attempt,
            status_code=result.status_code,
            success=result.success,
            failure=result.failure,
            created_at=finished_at,
        )
    )
    await db.execute(delete(Delivery).where(Delivery.created_at < finished_at - JOURNAL_KEEP))
    config.last_delivery_at = finished_at
    config.last_success = result.success
    config.consecutive_failures = 0 if result.success else config.consecutive_failures + 1
    if config.is_active and config.consecutive_failures >= DISABLE_AFTER:
        config.is_active = False
        db.add(
            Notification(
                tenant_id=config.tenant_id,
                kind="lead_webhook_disabled",
                text=DISABLED_MESSAGE,
                details={},
            )
        )
    return result


async def deliver_lead_webhook(
    ctx: dict[str, Any], tenant_id: str, event: LeadEvent, lead_id: str, delivery_id: str
) -> None:
    tenant = uuid.UUID(tenant_id)
    if tenant == DEMO_TENANT_ID:
        return
    attempt = int(ctx.get("job_try", 1))
    if not 1 <= attempt <= MAX_ATTEMPTS:
        return
    delivery = uuid.UUID(delivery_id)
    async with tenant_session(tenant) as db:
        config = await webhook_config(db, lock=True)
        if config is None or not config.is_active or event not in config.events:
            return
        previous = await db.scalar(
            select(Delivery)
            .where(Delivery.delivery_id == delivery)
            .order_by(Delivery.attempt.desc())
            .limit(1)
        )
        if previous is not None and (previous.success or previous.attempt >= attempt):
            return
        result = await deliver_attempt(db, config, event, uuid.UUID(lead_id), delivery, attempt)
        retry = result is not None and not result.success and config.is_active
    if retry and attempt < MAX_ATTEMPTS:
        raise Retry(defer=RETRY_DELAYS[attempt - 1])
