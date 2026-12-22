import io
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.channels.registry import get_adapters
from app.channels.telegram import TelegramAdapter
from app.core.config import get_settings
from app.core.storage import MemoryStorage
from app.llm import get_llm
from app.llm.fake import FakeLLM
from app.posts.publisher import PUBLISH_POST
from app.posts.writer import PlanIdea, PlanOut, PostTextOut
from tests.channel_helpers import make_channel
from tests.conftest import FakeSender, RecordingQueue, create_user, login
from tests.test_posts_publisher import TOKEN, FakeChannelApi


def jpeg() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (800, 1000), (240, 200, 210)).save(out, "JPEG")
    return out.getvalue()


async def _product(engine: AsyncEngine, tenant_id: uuid.UUID) -> uuid.UUID:
    async with engine.begin() as conn:
        pid = await conn.scalar(
            text(
                "INSERT INTO products (tenant_id, name, price) VALUES (:t, 'Букет пионов', 32000)"
                " RETURNING id"
            ),
            {"t": tenant_id},
        )
    assert isinstance(pid, uuid.UUID)
    return pid


@pytest.fixture
def channel_api(app: FastAPI) -> FakeChannelApi:
    fake = FakeChannelApi()

    async def no_sleep(_: float) -> None:
        return None

    telegram = TelegramAdapter(httpx.MockTransport(fake), sleep=no_sleep)
    app.dependency_overrides[get_adapters] = lambda: {"telegram": telegram}
    return fake


async def test_post_lifecycle_with_telegram_channel(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    queue: RecordingQueue,
    storage: MemoryStorage,
    channel_api: FakeChannelApi,
) -> None:
    pid = await _product(owner_engine, owner)
    created = await client.post(
        "/posts",
        json={"topic": "Привоз пионов", "product_ids": [str(pid), str(uuid.uuid4())]},
    )
    assert created.status_code == 201
    post = created.json()
    assert post["status"] == "idea"
    assert [p["name"] for p in post["products"]] == ["Букет пионов"]
    post_id = post["id"]

    empty = await client.post(
        f"/posts/{post_id}/publish", json={"confirm": True, "platforms": ["telegram"]}
    )
    assert (empty.status_code, empty.json()["detail"]) == (409, "post_body_empty")

    patched = await client.patch(
        f"/posts/{post_id}", json={"body": "Свежие пионы!", "hashtags": ["пионы", "#Пионы"]}
    )
    assert patched.json()["status"] == "draft"
    assert patched.json()["hashtags"] == ["#пионы"]

    no_channel = await client.post(
        f"/posts/{post_id}/publish", json={"confirm": True, "platforms": ["telegram"]}
    )
    assert (no_channel.status_code, no_channel.json()["detail"]) == (
        409,
        "post_channel_not_connected",
    )

    no_bot = await client.put("/posts/telegram-channel", json={"channel": "@pion_channel"})
    assert (no_bot.status_code, no_bot.json()["detail"]) == (409, "telegram_bot_missing")

    await make_channel(owner_engine, owner, type_="telegram", credentials={"token": TOKEN})
    missing = await client.put("/posts/telegram-channel", json={"channel": "@missing"})
    assert (missing.status_code, missing.json()["detail"]) == (422, "post_channel_not_found")
    connected = await client.put("/posts/telegram-channel", json={"channel": "@pion_channel"})
    assert connected.status_code == 200
    assert connected.json() == {
        "bot_connected": True,
        "telegram_channel_title": "Цветы Пион",
        "owner_telegram_linked": False,
    }

    unconfirmed = await client.post(
        f"/posts/{post_id}/publish", json={"confirm": False, "platforms": ["telegram"]}
    )
    assert unconfirmed.status_code == 422

    no_image = await client.post(
        f"/posts/{post_id}/publish", json={"confirm": True, "platforms": ["instagram"]}
    )
    assert (no_image.status_code, no_image.json()["detail"]) == (409, "post_image_required")

    upload = await client.post(
        f"/posts/{post_id}/image/upload", files={"file": ("photo.jpg", jpeg(), "image/jpeg")}
    )
    assert upload.status_code == 200
    assert upload.json()["image_source"] == "upload"
    image = await client.get(f"/posts/{post_id}/image")
    assert image.headers["content-type"] == "image/jpeg"
    assert Image.open(io.BytesIO(image.content)).size == (800, 1000)

    card = await client.post(f"/posts/{post_id}/image/card", json={"product_id": str(pid)})
    assert card.json()["image_source"] == "card"
    card_image = await client.get(f"/posts/{post_id}/image")
    assert Image.open(io.BytesIO(card_image.content)).size == (1080, 1350)

    published = await client.post(
        f"/posts/{post_id}/publish", json={"confirm": True, "platforms": ["telegram"]}
    )
    assert published.status_code == 200
    assert published.json()["status"] == "scheduled"
    assert queue.jobs[-1] == (PUBLISH_POST, (str(owner), post_id))

    cancelled = await client.post(f"/posts/{post_id}/cancel")
    assert cancelled.json()["status"] == "cancelled"

    at = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    scheduled = await client.post(
        f"/posts/{post_id}/schedule", json={"scheduled_at": at, "platforms": ["telegram"]}
    )
    assert scheduled.json()["status"] == "scheduled"
    assert queue.delays[-1] is not None and queue.delays[-1] > 3600

    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    too_early = await client.post(
        f"/posts/{post_id}/schedule", json={"scheduled_at": past, "platforms": ["telegram"]}
    )
    assert (too_early.status_code, too_early.json()["detail"]) == (422, "post_time_invalid")

    listed = await client.get("/posts")
    assert [item["id"] for item in listed.json()["items"]] == [post_id]

    deleted = await client.delete(f"/posts/{post_id}")
    assert deleted.status_code == 204
    assert (await client.get(f"/posts/{post_id}")).status_code == 404


async def test_upload_rejects_wrong_type(client: AsyncClient, owner: uuid.UUID) -> None:
    post_id = (await client.post("/posts", json={"topic": "Тема"})).json()["id"]
    res = await client.post(
        f"/posts/{post_id}/image/upload", files={"file": ("doc.pdf", b"%PDF-1.4", "image/jpeg")}
    )
    assert (res.status_code, res.json()["detail"]) == (415, "image_invalid_type")


async def test_channel_without_rights_is_refused(
    client: AsyncClient, app: FastAPI, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await make_channel(owner_engine, owner, type_="telegram", credentials={"token": TOKEN})
    fake = FakeChannelApi(member={"status": "member"})
    app.dependency_overrides[get_adapters] = lambda: {
        "telegram": TelegramAdapter(httpx.MockTransport(fake))
    }
    try:
        res = await client.put("/posts/telegram-channel", json={"channel": "@pion_channel"})
        assert (res.status_code, res.json()["detail"]) == (422, "post_channel_no_rights")
        bad = await client.put("/posts/telegram-channel", json={"channel": "pion channel"})
        assert bad.status_code == 422
    finally:
        app.dependency_overrides.pop(get_adapters, None)


async def test_plan_and_write_use_llm(
    client: AsyncClient, app: FastAPI, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    no_llm = await client.post("/posts/plan", json={})
    assert (no_llm.status_code, no_llm.json()["detail"]) == (503, "llm_unavailable")

    pid = await _product(owner_engine, owner)
    fake = FakeLLM(
        [
            PlanOut(
                ideas=[PlanIdea(day=1, kind="product_of_week", topic="Товар недели", products=[1])]
            ),
            PostTextOut(text="Букет пионов за 32 000 ₸ — товар недели!", hashtags=["пионы"]),
            PostTextOut(text="Только сегодня скидка 50%!", hashtags=[]),
        ]
    )
    app.dependency_overrides[get_llm] = lambda: fake
    try:
        plan = await client.post("/posts/plan", json={"count": 3, "lang": "ru"})
        assert plan.status_code == 201
        [idea] = plan.json()["items"]
        assert idea["status"] == "idea"
        assert [p["id"] for p in idea["products"]] == [str(pid)]

        written = await client.post(f"/posts/{idea['id']}/write", json={})
        assert written.status_code == 200
        assert written.json()["status"] == "draft"
        assert written.json()["hashtags"] == ["#пионы"]

        rejected = await client.post(f"/posts/{idea['id']}/write", json={})
        assert (rejected.status_code, rejected.json()["detail"]) == (422, "post_text_invalid")
    finally:
        app.dependency_overrides[get_llm] = lambda: None


async def test_manager_reads_but_cannot_change(
    client: AsyncClient, sender: FakeSender, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    post_id = (await client.post("/posts", json={"topic": "Тема"})).json()["id"]
    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)
    assert (await client.get("/posts")).status_code == 200
    assert (await client.get("/posts/settings")).status_code == 200
    assert (await client.get(f"/posts/{post_id}")).status_code == 200
    assert (await client.post("/posts", json={"topic": "Своя"})).status_code == 403
    assert (await client.patch(f"/posts/{post_id}", json={"body": "x"})).status_code == 403


async def test_posts_are_isolated_between_shops(
    client: AsyncClient, sender: FakeSender, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    post_id = (await client.post("/posts", json={"topic": "Тема"})).json()["id"]
    _, _, phone = await create_user(owner_engine, tenant_name="Другой магазин")
    await login(client, sender, phone)
    assert (await client.get(f"/posts/{post_id}")).status_code == 404
    assert (await client.get("/posts")).json()["items"] == []


async def test_demo_blocks_post_changes(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    await client.post("/demo/login")
    assert (await client.get("/posts")).status_code == 200
    res = await client.post("/posts", json={"topic": "Тема"})
    assert (res.status_code, res.json()["detail"]) == (403, "demo_read_only")
