"""Внешние ключи проверяются мимо RLS: чужой id из тела запроса обязана отклонить сама ручка."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.base import Base
from tests.agent_helpers import make_conversation
from tests.booking_helpers import make_staff
from tests.channel_helpers import make_channel
from tests.conftest import create_user


async def shop_rows(engine: AsyncEngine, tenant_id: uuid.UUID) -> dict[str, Any]:
    _, conversation_id = await make_conversation(engine, tenant_id)
    channel_id = await make_channel(engine, tenant_id, type_="whatsapp", secret=None)
    async with engine.begin() as conn:
        product_id = await conn.scalar(
            text(
                "INSERT INTO products (tenant_id, name, price, stock) "
                "VALUES (:t, 'Пионы', 1000, 0) RETURNING id"
            ),
            {"t": tenant_id},
        )
        customer_id = await conn.scalar(
            text("SELECT customer_id FROM conversations WHERE id = :c"), {"c": conversation_id}
        )
        template_id = await conn.scalar(
            text(
                "INSERT INTO message_templates (tenant_id, channel_id, title, name, body, status) "
                "VALUES (:t, :c, 'Акция', :n, 'Скидки', 'approved') RETURNING id"
            ),
            {"t": tenant_id, "c": channel_id, "n": f"t_{uuid.uuid4().hex[:8]}"},
        )
    return {
        "conversation": conversation_id,
        "channel": channel_id,
        "product": product_id,
        "customer": customer_id,
        "template": template_id,
        "staff": await make_staff(engine, tenant_id, "Мастер"),
    }


async def cross_shop_links(engine: AsyncEngine) -> list[str]:
    """Строки, которые ссылаются на строку другого магазина, по всем внешним ключам."""
    found = []
    async with engine.connect() as conn:
        for table in Base.metadata.tables.values():
            for key in table.foreign_keys:
                parent = key.column.table.name
                if table.name == "tenants" or parent == "tenants":
                    continue
                column = key.parent.name
                count = await conn.scalar(
                    text(
                        f'SELECT count(*) FROM "{table.name}" c JOIN "{parent}" p '  # noqa: S608
                        f'ON p.id = c."{column}" WHERE p.tenant_id <> c.tenant_id'
                    )
                )
                # Действия и правки команды Satushy при входе от имени владельца.
                if count and parent != "users":
                    found.append(f"{table.name}.{column}")
    return found


CASES: list[tuple[str, str, dict[str, Any]]] = [
    ("POST", "/campaigns", {"name": "а", "body": "б", "template_id": "{template}"}),
    ("POST", "/templates", {"channel_id": "{channel}", "title": "а", "body": "б"}),
    ("POST", "/products/{own_product}/waits", {"customer_id": "{customer}"}),
    ("POST", "/booking/staff", {"name": "а", "product_ids": ["{product}"]}),
    ("POST", "/booking/appointments", {"staff_id": "{staff}"}),
    ("POST", "/booking/appointments", {"staff_id": "{own_staff}", "product_id": "{product}"}),
    ("POST", "/booking/appointments", {"staff_id": "{own_staff}", "customer_id": "{customer}"}),
    ("PATCH", "/conversations/{own_conversation}", {"assignee_id": "{user}"}),
]


@pytest.mark.parametrize(("method", "path", "body"), CASES)
async def test_foreign_id_in_body_is_refused(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    method: str,
    path: str,
    body: dict[str, Any],
) -> None:
    stranger, user_id, _ = await create_user(owner_engine)
    foreign = await shop_rows(owner_engine, stranger)
    own = await shop_rows(owner_engine, owner)
    ids = {
        **foreign,
        **{f"own_{key}": value for key, value in own.items()},
        "user": user_id,
    }

    def fill(value: Any) -> Any:
        if isinstance(value, list):
            return [fill(item) for item in value]
        return value.format(**ids)

    payload = {key: fill(value) for key, value in body.items()}
    if path == "/booking/appointments":
        day = datetime.now(UTC).date() + timedelta(days=3)
        payload |= {"day": day.isoformat(), "start": "12:00"}

    response = await client.request(method, path.format(**ids), json=payload)

    assert response.status_code in (404, 409, 422), response.text
    assert "detail" in response.json()
    if response.status_code == 422:
        assert isinstance(response.json()["detail"], str), response.text
    assert await cross_shop_links(owner_engine) == []


async def test_foreign_product_is_dropped_from_post(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    stranger, *_ = await create_user(owner_engine)
    foreign = await shop_rows(owner_engine, stranger)
    response = await client.post(
        "/posts", json={"topic": "Акция", "product_ids": [str(foreign["product"])]}
    )
    assert response.status_code == 201
    assert response.json()["products"] == []
