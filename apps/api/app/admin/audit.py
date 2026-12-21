import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

SAFE_AUDIT_DETAIL_KEYS = frozenset(
    {
        "markup",
        "kzt_per_usd",
        "amount_kzt",
        "invoice_no",
        "admin_tenant_id",
        "impersonation",
        "rows",
    }
)


class AdminAuditItemOut(BaseModel):
    id: uuid.UUID
    created_at: datetime
    tenant_id: uuid.UUID
    tenant_name: str
    actor_id: uuid.UUID | None
    actor_name: str | None
    actor_email: str | None
    action: str
    details: dict[str, Any]


class AdminAuditPageOut(BaseModel):
    items: list[AdminAuditItemOut]
    next_before: uuid.UUID | None


def _safe_details(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    return {k: v for k, v in raw.items() if k in SAFE_AUDIT_DETAIL_KEYS}


async def collect_audit(
    session: AsyncSession, limit: int, before: uuid.UUID | None
) -> AdminAuditPageOut:
    rows = (
        (
            await session.execute(
                text("SELECT * FROM admin_audit_log(:limit, :before)"),
                {"limit": limit + 1, "before": before},
            )
        )
        .mappings()
        .all()
    )
    items = [
        AdminAuditItemOut(
            id=row["id"],
            created_at=row["created_at"],
            tenant_id=row["tenant_id"],
            tenant_name=row["tenant_name"],
            actor_id=row["actor_id"],
            actor_name=row["actor_name"],
            actor_email=row["actor_email"],
            action=row["action"],
            details=_safe_details(row["details"]),
        )
        for row in rows[:limit]
    ]
    return AdminAuditPageOut(
        items=items,
        next_before=rows[limit - 1]["id"] if len(rows) > limit else None,
    )
