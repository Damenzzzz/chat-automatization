import uuid

import pytest
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.assemble.extract import LlmArticle, LlmProduct, LlmRule, SiteDraftOut
from app.assemble.fetch import SiteReader
from app.assemble.service import ASSEMBLE, run, state_key
from app.core.config import get_settings
from app.llm.fake import FakeLLM
from tests.assemble_helpers import FakeSite, fake_dns, html
from tests.conftest import FakeSender, RecordingQueue, create_user, login

HOME = """
<h1>Цветы Пион</h1>
<p>Букеты в Алматы. Звоните: +7 (701) 123-45-67.</p>
<p>Роза красная — 1 500 ₸</p>
<p>Доставка по Алматы 2 000 ₸.</p>
<p>Адрес: ул. Абая, 150.</p>
<a href="/dostavka">Доставка</a>
"""


def fake_site() -> FakeSite:
    return FakeSite(
        {
            "shop.kz/": html(HOME),
            "shop.kz/dostavka": html("<p>Возврат в течение 14 дней с чеком.</p>"),
        }
    )


def llm_answer() -> SiteDraftOut:
    return SiteDraftOut(
        about="Цветочный магазин в Алматы.",
        greeting="Здравствуйте! Помогу выбрать букет.",
        rules=[
            LlmRule(key="delivery", text="По Алматы 2 000 ₸.", quote="Доставка по Алматы 2 000 ₸")
        ],
        articles=[
            LlmArticle(
                kind="address", title="Адрес", text="ул. Абая, 150", quote="Адрес: ул. Абая, 150"
            ),
            LlmArticle(
                kind="returns",
                title="Возврат",
                text="Возврат в течение 14 дней с чеком.",
                quote="Возврат в течение 14 дней",
            ),
        ],
        products=[LlmProduct(name="Роза красная", price="1 500 ₸")],
    )


async def assemble(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    redis: Redis,
    tenant_id: uuid.UUID,
) -> dict[str, object]:
    fake_dns(monkeypatch)
    started = await client.post("/bot-assemble", json={"url": "shop.kz"})
    assert started.status_code == 202, started.text
    reader = SiteReader(transport=fake_site().transport())
    state = await run(tenant_id, redis, FakeLLM([llm_answer()]), reader)
    assert state is not None and state.status == "ready"
    body = (await client.get("/bot-assemble")).json()
    assert body["status"] == "ready"
    return dict(body["draft"])


async def test_start_queues_only_tenant_id(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_dns(monkeypatch)
    started = await client.post("/bot-assemble", json={"url": "https://shop.kz/"})
    assert started.status_code == 202
    body = started.json()
    assert body["status"] == "reading"
    assert body["progress"]["stage"] == "queued"
    assert "run_id" not in body
    assert queue.jobs == [(ASSEMBLE, (str(owner),))]
    assert 0 < await redis.ttl(state_key(owner)) <= 86400

    again = await client.post("/bot-assemble", json={"url": "https://shop.kz/"})
    assert again.status_code == 409
    assert again.json()["detail"] == "assemble_running"


async def test_private_url_is_rejected(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue
) -> None:
    response = await client.post("/bot-assemble", json={"url": "http://192.168.1.1/admin"})
    assert response.status_code == 422
    assert response.json()["detail"] == "site_url_private"
    assert queue.jobs == []


async def test_runs_are_limited(
    client: AsyncClient, owner: uuid.UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_dns(monkeypatch)
    for _ in range(5):
        assert (await client.post("/bot-assemble", json={"url": "shop.kz"})).status_code in (
            202,
            409,
        )
        assert (await client.delete("/bot-assemble")).status_code == 204
    limited = await client.post("/bot-assemble", json={"url": "shop.kz"})
    assert limited.status_code == 429


async def test_site_failure_is_reported(
    client: AsyncClient, owner: uuid.UUID, redis: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_dns(monkeypatch)
    await client.post("/bot-assemble", json={"url": "shop.kz"})
    reader = SiteReader(transport=FakeSite().transport())
    await run(owner, redis, None, reader)
    body = (await client.get("/bot-assemble")).json()
    assert (body["status"], body["error"]) == ("failed", "site_unavailable")


async def test_apply_and_repeat(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    queue: RecordingQueue,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    saved = await client.put(
        "/bot-profile",
        json={
            "tone": "тёплый",
            "greeting": "Сәлеметсіз бе!",
            "rules": {"payment": "Оплата: Kaspi"},
        },
    )
    assert saved.status_code == 200
    draft = await assemble(client, monkeypatch, redis, owner)

    assert draft["about"] == "Цветочный магазин в Алматы."
    articles = {a["title"]: a for a in draft["articles"]}  # type: ignore[attr-defined]
    assert set(articles) == {"Адрес", "Возврат"}
    product = draft["products"][0]  # type: ignore[index]
    assert (product["name"], product["price"]) == ("Роза красная", 1500)

    choice = {
        "about": "Цветочный магазин в Алматы.",
        "greeting": "",
        "rules": [{"key": "delivery", "text": "По Алматы 2 000 ₸."}],
        "articles": [{"title": "Возврат", "text": "Возврат 14 дней, только с чеком."}],
        "products": [{"id": product["id"], "name": "Роза красная"}],
    }
    applied = await client.post("/bot-assemble/apply", json=choice)
    assert applied.status_code == 200, applied.text
    assert applied.json() == {
        "profile_version": 2,
        "articles_added": 1,
        "articles_skipped": 0,
        "products_added": 1,
        "products_skipped": 0,
    }
    profile = (await client.get("/bot-profile")).json()
    assert profile["tone"] == "тёплый"
    assert profile["greeting"] == "Сәлеметсіз бе!"
    assert profile["rules"] == {
        "payment": "Оплата: Kaspi",
        "delivery": "Доставка: По Алматы 2 000 ₸.",
        "about": "О магазине: Цветочный магазин в Алматы.",
    }
    kb = (await client.get("/kb")).json()["items"]
    assert [(k["title"], k["text"], k["source"], k["indexing"]) for k in kb] == [
        ("Возврат", "Возврат 14 дней, только с чеком.", "manual", True)
    ]
    products = (await client.get("/products")).json()["items"]
    assert [(p["name"], p["price"], p["stock"]) for p in products] == [("Роза красная", 1500, None)]
    assert ("reindex_embeddings", (str(owner),)) in queue.jobs

    again = await client.post("/bot-assemble/apply", json=choice)
    assert again.json() == {
        "profile_version": None,
        "articles_added": 0,
        "articles_skipped": 1,
        "products_added": 0,
        "products_skipped": 1,
    }
    async with owner_engine.connect() as conn:
        counts = (
            await conn.execute(
                text(
                    "SELECT (SELECT count(*) FROM bot_profiles WHERE tenant_id = :t),"
                    " (SELECT count(*) FROM kb_chunks WHERE tenant_id = :t),"
                    " (SELECT count(*) FROM products WHERE tenant_id = :t)"
                ),
                {"t": owner},
            )
        ).one()
    assert tuple(counts) == (2, 1, 1)


async def test_apply_ignores_unknown_product_and_needs_draft(
    client: AsyncClient, owner: uuid.UUID, redis: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    empty = await client.post("/bot-assemble/apply", json={})
    assert empty.status_code == 409
    assert empty.json()["detail"] == "assemble_no_draft"

    await assemble(client, monkeypatch, redis, owner)
    applied = await client.post("/bot-assemble/apply", json={"products": [{"id": "nope"}]})
    assert applied.json()["products_skipped"] == 1
    assert (await client.get("/products")).json()["total"] == 0


async def test_shops_are_isolated(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    sender: FakeSender,
    redis: Redis,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await assemble(client, monkeypatch, redis, owner)
    _, _, phone = await create_user(owner_engine, tenant_name="Другой магазин")
    await login(client, sender, phone)

    assert (await client.get("/bot-assemble")).json()["status"] == "idle"
    applied = await client.post("/bot-assemble/apply", json={})
    assert applied.status_code == 409
    assert await redis.exists(state_key(owner))


async def test_clear_cancels_running(
    client: AsyncClient, owner: uuid.UUID, redis: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_dns(monkeypatch)
    await client.post("/bot-assemble", json={"url": "shop.kz"})
    assert (await client.delete("/bot-assemble")).status_code == 204
    reader = SiteReader(transport=fake_site().transport())
    assert await run(owner, redis, None, reader) is None
    assert (await client.get("/bot-assemble")).json()["status"] == "idle"


async def test_manager_is_forbidden(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, sender: FakeSender
) -> None:
    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)
    for method, path in [
        ("GET", "/bot-assemble"),
        ("POST", "/bot-assemble"),
        ("POST", "/bot-assemble/apply"),
        ("DELETE", "/bot-assemble"),
    ]:
        body = {"url": "shop.kz"} if method == "POST" else None
        response = await client.request(method, path, json=body)
        assert response.status_code == 403, path


async def test_demo_cannot_assemble(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, queue: RecordingQueue
) -> None:
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    await client.post("/demo/login")
    response = await client.post("/bot-assemble", json={"url": "shop.kz"})
    assert response.status_code == 403
    assert response.json()["detail"] == "demo_read_only"
    assert all(job[0] != ASSEMBLE for job in queue.jobs)
