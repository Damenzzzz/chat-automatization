import uuid
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine


async def shop_events(engine: AsyncEngine, tenant_id: uuid.UUID) -> list[Any]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT kind, subject_type, subject_id, data FROM shop_events"
                " WHERE tenant_id = :t ORDER BY created_at, kind"
            ),
            {"t": tenant_id},
        )
        return list(rows)


async def event_kinds(engine: AsyncEngine, tenant_id: uuid.UUID) -> list[str]:
    return [row.kind for row in await shop_events(engine, tenant_id)]
