import asyncio
import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from app.catalog.normalize import content_hash, name_hash
from app.core.config import get_settings
from app.db.session import tenant_session
from app.models import Product
from tests.conftest import FakeSender, RecordingQueue, create_user, login


async def test_create_product_sets_search_data(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue
) -> None:
    response = await client.post(
        "/products",
        json={
            "name": "  Пионы  белые ",
            "sku": " p- 1 ",
            "category": "Цветы",
            "description": "Букет",
            "price": 0,
            "stock": 4,
        },
    )

    assert response.status_code == 201, response.text
    result = response.json()
    assert result["name"] == "Пионы белые"
    assert result["sku"] == "p- 1"
    assert (result["price"], result["stock"], result["indexed"]) == (0, 4, False)
    assert (await client.get("/products", params={"q": "пионы"})).json()["items"] == [result]
    assert queue.jobs == [("reindex_embeddings", (str(owner),))]

    async with tenant_session(owner) as db:
        product = await db.get_one(Product, uuid.UUID(result["id"]))
        assert product.sku_norm == "P1"
        assert product.name_hash == name_hash("Пионы белые")
        assert product.content_hash == content_hash("Пионы белые", "Букет", "Цветы", {})
        assert product.embedding_stale


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"name": "  "},
        {"name": "я" * 301},
        {"name": "Пионы", "price": -1},
        {"name": "Пионы", "price": 2.5},
        {"name": "Пионы", "stock": -1},
        {"name": "Пионы", "is_active": False},
    ],
)
async def test_invalid_product_is_rejected(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue, body: dict[str, object]
) -> None:
    assert (await client.post("/products", json=body)).status_code == 422
    assert (await client.get("/products")).json()["total"] == 0
    assert queue.jobs == []


async def test_parallel_create_uses_normalized_sku_uniqueness(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue
) -> None:
    results = await asyncio.gather(
        client.post("/products", json={"name": "Пионы", "sku": "pn-001"}),
        client.post("/products", json={"name": "Розы", "sku": "PN 001"}),
    )
    assert sorted(response.status_code for response in results) == [201, 409]
    assert next(r for r in results if r.status_code == 409).json() == {"detail": "sku_taken"}
    assert queue.jobs == [("reindex_embeddings", (str(owner),))]


async def test_create_sku_is_scoped_to_shop(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, sender: FakeSender
) -> None:
    body = {"name": "Пионы", "sku": "P-1"}
    first = await client.post("/products", json=body)
    _, _, phone = await create_user(owner_engine, tenant_name="Другой магазин")
    await login(client, sender, phone)
    second = await client.post("/products", json=body)

    assert first.status_code == second.status_code == 201
    assert first.json()["id"] != second.json()["id"]
    assert (await client.get("/products")).json()["items"] == [second.json()]


async def test_manager_cannot_create_product(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, sender: FakeSender
) -> None:
    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)

    assert (await client.post("/products", json={"name": "Пионы"})).status_code == 403


async def test_demo_cannot_create_or_edit_product(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    assert (await client.post("/demo/login")).status_code == 200
    product_id = (await client.get("/products")).json()["items"][0]["id"]

    for response in (
        await client.post("/products", json={"name": "Пионы"}),
        await client.patch(f"/products/{product_id}", json={"name": "Пионы"}),
    ):
        assert response.status_code == 403
        assert response.json() == {"detail": "demo_read_only"}


async def test_create_product_is_rate_limited_per_shop(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, sender: FakeSender
) -> None:
    for i in range(120):
        response = await client.post("/products", json={"name": f"Товар {i}"})
        assert response.status_code == 201, response.text
    rejected = await client.post("/products", json={"name": "Ещё товар"})
    assert rejected.status_code == 429
    assert rejected.headers["Retry-After"] == "3600"

    _, _, phone = await create_user(owner_engine, tenant_name="Другой магазин")
    await login(client, sender, phone)
    assert (await client.post("/products", json={"name": "Ещё товар"})).status_code == 201
