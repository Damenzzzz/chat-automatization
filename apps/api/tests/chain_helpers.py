import json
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


class FakeOutbound:
    def __init__(self) -> None:
        self.sent: list[tuple[uuid.UUID, str, str]] = []
        self.error: str | None = None

    async def send(self, channel_id: uuid.UUID, customer: str, message: Any) -> None:
        if self.error:
            from app.channels.types import ChannelError

            raise ChannelError(self.error)
        self.sent.append((channel_id, customer, message.text))


async def customer_dialog(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    *,
    hours_ago: float = 1,
    channel: str = "telegram",
    name: str = "Айгерим",
) -> tuple[uuid.UUID, uuid.UUID]:
    """Покупатель в канале, который писал `hours_ago` часов назад."""
    from tests.agent_helpers import make_conversation
    from tests.channel_helpers import make_channel

    _, conversation_id = await make_conversation(engine, tenant_id)
    channel_id = await make_channel(engine, tenant_id, type_=channel)
    async with engine.begin() as conn:
        customer_id: uuid.UUID = await conn.scalar(
            text(
                "UPDATE customers SET channel = :ch, name = :n WHERE id ="
                " (SELECT customer_id FROM conversations WHERE id = :i) RETURNING id"
            ),
            {"ch": channel, "n": name, "i": conversation_id},
        )
        await conn.execute(
            text("UPDATE conversations SET channel_id = :c WHERE id = :i"),
            {"c": channel_id, "i": conversation_id},
        )
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                " VALUES (:t, :i, 'customer', 'Здравствуйте', now() - make_interval(secs => :s))"
            ),
            {"t": tenant_id, "i": conversation_id, "s": hours_ago * 3600},
        )
    return customer_id, conversation_id


async def insert_step(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    chain: str = "freed_slot",
    step: str = "task",
    **values: Any,
) -> uuid.UUID:
    row = {"status": "needs_owner", "summary": "Освободилось окно", **values}
    if "conversation_id" in row:
        row["details"] = json.dumps({"conversation_id": str(row.pop("conversation_id"))})
    columns = ", ".join(row)
    params = ", ".join(f"cast(:{k} AS jsonb)" if k == "details" else f":{k}" for k in row)
    async with engine.begin() as conn:
        step_id: uuid.UUID = await conn.scalar(
            text(
                f"INSERT INTO chain_steps (tenant_id, chain, step, due_at, {columns})"  # noqa: S608
                f" VALUES (:t, :chain, :step, now(), {params}) RETURNING id"
            ),
            {"t": tenant_id, "chain": chain, "step": step, **row},
        )
    return step_id


async def chain_steps(
    engine: AsyncEngine, tenant_id: uuid.UUID, chain: str | None = None
) -> list[Any]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT * FROM chain_steps WHERE tenant_id = :t"
                " AND (CAST(:c AS text) IS NULL OR chain = :c) ORDER BY due_at, step"
            ),
            {"t": tenant_id, "c": chain},
        )
        return list(rows)


async def enable_chain(
    engine: AsyncEngine, tenant_id: uuid.UUID, kind: str, **settings: Any
) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO chains (tenant_id, kind, enabled, settings)"
                " VALUES (:t, :k, true, cast(:s AS jsonb))"
                " ON CONFLICT (tenant_id, kind) DO UPDATE SET enabled = true,"
                " settings = excluded.settings"
            ),
            {"t": tenant_id, "k": kind, "s": json.dumps(settings)},
        )
