import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.catalog.reindex import reindex_tenant
from app.core.config import get_settings
from tests.conftest import FakeSender, RecordingQueue, create_user, login
from tests.fake_ml import FakeML


async def _insert_chunk(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    *,
    source: str = "delivery",
    title: str | None = "Доставка",
    body: str = "Доставляем по Алматы за 2 000 ₸.",
) -> uuid.UUID:
    async with engine.begin() as conn:
        chunk_id: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO kb_chunks (tenant_id, source, title, text)"
                " VALUES (:t, :s, :title, :body) RETURNING id"
            ),
            {"t": tenant_id, "s": source, "title": title, "body": body},
        )
    return chunk_id


async def test_create_and_list_kb_chunks(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue
) -> None:
    created = await client.post(
        "/kb",
        json={"title": "  Возврат и обмен  ", "text": "  Возврат в течение 14 дней с чеком.  "},
    )

    assert created.status_code == 201, created.text
    item = created.json()
    assert item["title"] == "Возврат и обмен"
    assert item["text"] == "Возврат в течение 14 дней с чеком."
    assert item["source"] == "manual"
    assert item["indexing"] is True
    assert item["created_at"] and item["updated_at"]
    assert ("reindex_embeddings", (str(owner),)) in queue.jobs

    listed = await client.get("/kb")
    assert listed.status_code == 200
    body = listed.json()
    assert body["total"] == 1
    assert body["items"][0]["id"] == item["id"]

    await reindex_tenant(owner, FakeML())
    after = (await client.get("/kb")).json()
    assert after["items"][0]["indexing"] is False


async def test_search_filter_and_pagination(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await _insert_chunk(
        owner_engine,
        owner,
        source="delivery",
        title="Доставка",
        body="Курьер привозит букет по Алматы.",
    )
    await _insert_chunk(
        owner_engine,
        owner,
        source="unanswered",
        title="Оплата Kaspi Red",
        body="Принимаем Kaspi Red от 30 000 ₸.",
    )
    await _insert_chunk(
        owner_engine,
        owner,
        source="manual",
        title="Қазақша жеткізу",
        body="Алматы қаласы бойынша тегін жеткізу 40 000 ₸ бастап.",
    )

    by_title = (await client.get("/kb", params={"q": "kaspi"})).json()
    assert by_title["total"] == 1
    assert by_title["items"][0]["source"] == "unanswered"

    by_text = (await client.get("/kb", params={"q": "тегін"})).json()
    assert by_text["total"] == 1
    assert by_text["items"][0]["title"] == "Қазақша жеткізу"

    by_source = (await client.get("/kb", params={"source": "delivery"})).json()
    assert by_source["total"] == 1
    assert by_source["items"][0]["title"] == "Доставка"

    page = (await client.get("/kb", params={"limit": 2, "offset": 1})).json()
    assert page["total"] == 3
    assert len(page["items"]) == 2


async def test_list_isolates_tenants(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    other, _, _ = await create_user(owner_engine, tenant_name="Другой")
    await _insert_chunk(owner_engine, other, title="Чужая статья", body="Секретные условия.")
    await _insert_chunk(owner_engine, owner, title="Своя статья", body="Наши условия.")

    response = await client.get("/kb")
    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 1
    assert body["items"][0]["title"] == "Своя статья"


@pytest.mark.parametrize(
    "payload",
    [
        {"title": "Доставка", "text": ""},
        {"title": "Доставка", "text": "   "},
        {"title": "а" * 201, "text": "Ок"},
        {"title": "Доставка", "text": "я" * 4001},
        {"title": "Доставка", "text": "Ок", "source": "delivery"},
    ],
)
async def test_invalid_create_is_rejected(
    client: AsyncClient, owner: uuid.UUID, payload: dict[str, object]
) -> None:
    response = await client.post("/kb", json=payload)
    assert response.status_code == 422


async def test_blank_title_normalizes_to_none(client: AsyncClient, owner: uuid.UUID) -> None:
    response = await client.post("/kb", json={"title": "   ", "text": "Самовывоз бесплатно."})
    assert response.status_code == 201
    assert response.json()["title"] is None


async def test_manager_can_read_and_create(
    client: AsyncClient, owner: uuid.UUID, sender: FakeSender, owner_engine: AsyncEngine
) -> None:
    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)

    created = await client.post("/kb", json={"title": "График", "text": "Ежедневно с 9 до 21."})
    assert created.status_code == 201
    listed = await client.get("/kb")
    assert listed.status_code == 200
    assert listed.json()["total"] == 1


async def test_demo_can_read_but_cannot_create(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    await client.post("/demo/login")

    listed = await client.get("/kb")
    assert listed.status_code == 200
    assert listed.json()["total"] > 0

    created = await client.post("/kb", json={"title": "Тест", "text": "Проба."})
    assert created.status_code == 403
    assert created.json()["detail"] == "demo_read_only"
