import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

ATTENTION_LIMIT = 50

AttentionReason = Literal[
    "balance_empty",
    "balance_low",
    "channel_error",
    "no_channel",
    "quiet",
    "onboarding_stuck",
    "webhook_disabled",
]


class AttentionItemOut(BaseModel):
    tenant_id: uuid.UUID
    name: str
    status: Literal["onboarding", "active", "suspended"]
    balance_kzt: int
    reasons: list[AttentionReason]
    last_message_at: datetime | None
    created_at: datetime


class AdminAttentionOut(BaseModel):
    items: list[AttentionItemOut]


async def collect_attention(
    session: AsyncSession, limit: int = ATTENTION_LIMIT
) -> AdminAttentionOut:
    rows = (
        (
            await session.execute(
                text("SELECT * FROM admin_attention_tenants(:limit)"),
                {"limit": limit},
            )
        )
        .mappings()
        .all()
    )
    return AdminAttentionOut(items=[AttentionItemOut.model_validate(row) for row in rows])
