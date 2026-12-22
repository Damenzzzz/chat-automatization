import uuid
from datetime import UTC, datetime, time

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent import booking as agent_booking

# 09:00 в Алматы (UTC+5), вторник.
NOW = datetime(2026, 12, 22, 4, 0, tzinfo=UTC)


def freeze(monkeypatch: pytest.MonkeyPatch, moment: datetime = NOW) -> None:
    monkeypatch.setattr(agent_booking, "utcnow", lambda: moment)


async def enable_booking(engine: AsyncEngine, tenant_id: uuid.UUID, **rules: object) -> None:
    values = {"enabled": True, "step_min": 60, "lead_min": 60, **rules}
    columns = ", ".join(values)
    params = ", ".join(f":{k}" for k in values)
    async with engine.begin() as conn:
        await conn.execute(
            text(
                f"INSERT INTO booking_settings (tenant_id, {columns}) VALUES (:t, {params})"  # noqa: S608
            ),
            {"t": tenant_id, **values},
        )


async def make_staff(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    name: str,
    *,
    start: time = time(10),
    end: time = time(19),
    products: list[uuid.UUID] | None = None,
    position: int = 0,
) -> uuid.UUID:
    async with engine.begin() as conn:
        staff_id: uuid.UUID = await conn.scalar(
            text("INSERT INTO staff (tenant_id, name, position) VALUES (:t, :n, :p) RETURNING id"),
            {"t": tenant_id, "n": name, "p": position},
        )
        for weekday in range(7):
            await conn.execute(
                text(
                    "INSERT INTO staff_hours (tenant_id, staff_id, weekday, start_time, end_time)"
                    " VALUES (:t, :s, :w, :a, :b)"
                ),
                {"t": tenant_id, "s": staff_id, "w": weekday, "a": start, "b": end},
            )
        for product_id in products or []:
            await conn.execute(
                text(
                    "INSERT INTO staff_services (tenant_id, staff_id, product_id)"
                    " VALUES (:t, :s, :p)"
                ),
                {"t": tenant_id, "s": staff_id, "p": product_id},
            )
    return staff_id


async def product_id(engine: AsyncEngine, tenant_id: uuid.UUID, name: str) -> uuid.UUID:
    async with engine.connect() as conn:
        value: uuid.UUID = await conn.scalar(
            text("SELECT id FROM products WHERE tenant_id = :t AND name = :n"),
            {"t": tenant_id, "n": name},
        )
    return value
