import uuid
from datetime import timedelta

from pydantic import BaseModel, Field
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import CampaignRecipient, Conversation, Customer, Lead, Message

ATTRIBUTION_WINDOW = timedelta(days=3)


class CampaignStats(BaseModel):
    total: int = 0
    pending: int = 0
    sending: int = 0
    sent: int = 0
    failed: int = 0
    skipped: int = 0
    skip_reasons: dict[str, int] = Field(default_factory=dict)
    fail_reasons: dict[str, int] = Field(default_factory=dict)
    sent_via_template: int = 0
    replied_3d: int = 0
    leads_3d: int = 0
    leads_3d_total_kzt: int = 0
    opted_out: int = 0


async def campaign_stats(db: AsyncSession, campaign_id: uuid.UUID) -> CampaignStats:
    rows = (
        await db.execute(
            select(
                CampaignRecipient.status,
                CampaignRecipient.reason,
                CampaignRecipient.via,
                func.count(CampaignRecipient.id),
            )
            .where(CampaignRecipient.campaign_id == campaign_id)
            .group_by(CampaignRecipient.status, CampaignRecipient.reason, CampaignRecipient.via)
        )
    ).all()

    counts = {"pending": 0, "sending": 0, "sent": 0, "failed": 0, "skipped": 0}
    skip_reasons: dict[str, int] = {}
    fail_reasons: dict[str, int] = {}
    sent_via_template = 0
    total = 0
    for status_name, reason, via, cnt in rows:
        n = int(cnt or 0)
        total += n
        if status_name in counts:
            counts[status_name] += n
        if status_name == "skipped":
            key = reason or "unknown"
            skip_reasons[key] = skip_reasons.get(key, 0) + n
        if status_name == "failed":
            key = reason or "unknown"
            fail_reasons[key] = fail_reasons.get(key, 0) + n
        if status_name == "sent" and via == "template":
            sent_via_template += n

    replied_3d = 0
    leads_3d = 0
    leads_3d_total_kzt = 0
    opted_out = 0

    if counts["sent"] > 0:
        replied_3d = int(
            await db.scalar(
                select(func.count(func.distinct(CampaignRecipient.customer_id)))
                .select_from(CampaignRecipient)
                .join(
                    Conversation,
                    (Conversation.customer_id == CampaignRecipient.customer_id)
                    & Conversation.sandbox.is_(False),
                )
                .join(Message, Message.conversation_id == Conversation.id)
                .where(
                    CampaignRecipient.campaign_id == campaign_id,
                    CampaignRecipient.status == "sent",
                    CampaignRecipient.sent_at.is_not(None),
                    Message.role == "customer",
                    Message.created_at > CampaignRecipient.sent_at,
                    Message.created_at <= CampaignRecipient.sent_at + ATTRIBUTION_WINDOW,
                    text("coalesce(messages.trace->>'campaign_opt_out', 'false') <> 'true'"),
                )
            )
            or 0
        )

        lead_row = (
            await db.execute(
                select(
                    func.count(func.distinct(Lead.id)),
                    func.coalesce(func.sum(Lead.total_kzt), 0),
                )
                .select_from(CampaignRecipient)
                .join(
                    Conversation,
                    (Conversation.customer_id == CampaignRecipient.customer_id)
                    & Conversation.sandbox.is_(False),
                )
                .join(Lead, Lead.conversation_id == Conversation.id)
                .where(
                    CampaignRecipient.campaign_id == campaign_id,
                    CampaignRecipient.status == "sent",
                    CampaignRecipient.sent_at.is_not(None),
                    Lead.status != "cancelled",
                    Lead.created_at > CampaignRecipient.sent_at,
                    Lead.created_at <= CampaignRecipient.sent_at + ATTRIBUTION_WINDOW,
                )
            )
        ).one()
        leads_3d = int(lead_row[0] or 0)
        leads_3d_total_kzt = int(lead_row[1] or 0)

        opted_out = int(
            await db.scalar(
                select(func.count(func.distinct(CampaignRecipient.customer_id)))
                .select_from(CampaignRecipient)
                .join(Customer, Customer.id == CampaignRecipient.customer_id)
                .where(
                    CampaignRecipient.campaign_id == campaign_id,
                    CampaignRecipient.status == "sent",
                    CampaignRecipient.sent_at.is_not(None),
                    Customer.marketing_opt_out.is_(True),
                    Customer.marketing_opt_out_at.is_not(None),
                    Customer.marketing_opt_out_at >= CampaignRecipient.sent_at,
                )
            )
            or 0
        )

    return CampaignStats(
        total=total,
        pending=counts["pending"],
        sending=counts["sending"],
        sent=counts["sent"],
        failed=counts["failed"],
        skipped=counts["skipped"],
        skip_reasons=skip_reasons,
        fail_reasons=fail_reasons,
        sent_via_template=sent_via_template,
        replied_3d=replied_3d,
        leads_3d=leads_3d,
        leads_3d_total_kzt=leads_3d_total_kzt,
        opted_out=opted_out,
    )


async def list_campaign_counts(
    db: AsyncSession, campaign_ids: list[uuid.UUID]
) -> dict[uuid.UUID, dict[str, int]]:
    if not campaign_ids:
        return {}
    rows = (
        await db.execute(
            select(
                CampaignRecipient.campaign_id,
                CampaignRecipient.status,
                func.count(CampaignRecipient.id),
            )
            .where(CampaignRecipient.campaign_id.in_(campaign_ids))
            .group_by(CampaignRecipient.campaign_id, CampaignRecipient.status)
        )
    ).all()
    result: dict[uuid.UUID, dict[str, int]] = {
        cid: {"total": 0, "pending": 0, "sending": 0, "sent": 0, "failed": 0, "skipped": 0}
        for cid in campaign_ids
    }
    for cid, status_name, cnt in rows:
        n = int(cnt or 0)
        bucket = result[cid]
        bucket["total"] += n
        if status_name in bucket:
            bucket[status_name] += n
    return result
