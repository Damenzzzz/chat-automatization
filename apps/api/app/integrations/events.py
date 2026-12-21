import uuid
from collections.abc import Sequence

import structlog
from redis.exceptions import RedisError
from sqlalchemy import select

from app.core.queue import Queue
from app.db.session import tenant_session
from app.integrations.delivery import DELIVER_WEBHOOK, LeadEvent, webhook_config
from app.models import Conversation, Lead, Tenant
from app.seed import DEMO_TENANT_ID

log = structlog.get_logger()


async def enqueue_leads(
    queue: Queue, tenant_id: uuid.UUID, event: LeadEvent, lead_ids: Sequence[uuid.UUID]
) -> None:
    if tenant_id == DEMO_TENANT_ID or not lead_ids:
        return
    async with tenant_session(tenant_id) as db:
        config = await webhook_config(db)
        if config is None or not config.is_active or event not in config.events:
            return
        eligible = list(
            await db.scalars(
                select(Lead.id)
                .join(Conversation, Conversation.id == Lead.conversation_id)
                .join(Tenant, Tenant.id == Lead.tenant_id)
                .where(Lead.id.in_(lead_ids), ~Conversation.sandbox, Tenant.status != "suspended")
            )
        )
    for lead_id in eligible:
        delivery_id = str(uuid.uuid4())
        try:
            await queue.enqueue(
                DELIVER_WEBHOOK,
                str(tenant_id),
                event,
                str(lead_id),
                delivery_id,
                job_id=delivery_id,
            )
        except (RedisError, OSError):
            log.warning(
                "lead_webhook.enqueue_failed", tenant_id=str(tenant_id), delivery_id=delivery_id
            )
