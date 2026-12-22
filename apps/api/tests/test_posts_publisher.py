import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import text, update
from sqlalchemy.ext.asyncio import AsyncEngine

from app.channels.telegram import TelegramAdapter
from app.channels.types import ChannelConfig, ChannelError
from app.core.storage import MemoryStorage
from app.db.session import tenant_session
from app.models import Post
from app.posts.publisher import PUBLISH_POST, PublishDeps, handle_due_posts, process_post
from tests.channel_helpers import make_channel
from tests.conftest import RecordingQueue, create_user

TOKEN = "123456:AAFakeTokenForTestsOnly_abcdefgh"
CONFIG = ChannelConfig(
    id=uuid.uuid4(),
    tenant_id=uuid.uuid4(),
    type="telegram",
    status="active",
    credentials={"token": TOKEN},
)


class FakeChannelApi:
    def __init__(self, *, chat_type: str = "channel", member: dict[str, Any] | None = None) -> None:
        self.chat_type = chat_type
        self.member = member or {"status": "administrator", "can_post_messages": True}
        self.calls: list[tuple[str, dict[str, Any], bytes]] = []
        self.next_id = 100

    def __call__(self, request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        content = request.content
        payload: dict[str, Any] = {}
        if request.headers.get("content-type", "").startswith("application/json"):
            payload = json.loads(content or b"{}")
        self.calls.append((method, payload, content))
        if method == "getChat":
            if payload["chat_id"] == "@missing":
                return httpx.Response(
                    400, json={"ok": False, "error_code": 400, "description": "chat not found"}
                )
            result: Any = {"id": -1001234567890, "type": self.chat_type, "title": "Цветы Пион"}
        elif method == "getMe":
            result = {"id": 42, "is_bot": True, "username": "pion_bot"}
        elif method == "getChatMember":
            result = self.member
        else:
            self.next_id += 1
            result = {"message_id": self.next_id}
        return httpx.Response(200, json={"ok": True, "result": result})

    def methods(self) -> list[str]:
        return [m for m, _, _ in self.calls]


def adapter(fake: FakeChannelApi) -> TelegramAdapter:
    async def no_sleep(_: float) -> None:
        return None

    return TelegramAdapter(httpx.MockTransport(fake), sleep=no_sleep)


async def test_post_channel_checks_admin_rights() -> None:
    ok = await adapter(FakeChannelApi()).post_channel(CONFIG, "@pion_channel")
    assert (ok.chat_id, ok.title, ok.can_post) == ("-1001234567890", "Цветы Пион", True)

    member = {"status": "administrator", "can_post_messages": False}
    no_rights = await adapter(FakeChannelApi(member=member)).post_channel(CONFIG, "@pion")
    assert no_rights.can_post is False

    with pytest.raises(ChannelError):
        await adapter(FakeChannelApi(chat_type="group")).post_channel(CONFIG, "@group")
    with pytest.raises(ChannelError):
        await adapter(FakeChannelApi()).post_channel(CONFIG, "@missing")


async def test_post_uploads_photo_and_splits_long_text() -> None:
    fake = FakeChannelApi()
    message_id = await adapter(fake).post(CONFIG, "-100", "Короткий пост", b"JPEGDATA")
    assert message_id == "101"
    assert fake.methods() == ["sendPhoto"]
    assert b"JPEGDATA" in fake.calls[0][2]
    assert "Короткий пост".encode() in fake.calls[0][2]

    fake = FakeChannelApi()
    long_text = "Слово " * 300
    await adapter(fake).post(CONFIG, "-100", long_text, "https://cdn.example.kz/p.jpg")
    assert fake.methods() == ["sendPhoto", "sendMessage"]
    assert fake.calls[0][1]["caption"] == ""
    assert fake.calls[1][1]["text"].startswith("Слово Слово")

    fake = FakeChannelApi()
    assert await adapter(fake).post(CONFIG, "-100", "Без фото", None) == "101"
    assert fake.methods() == ["sendMessage"]


class FakePoster:
    def __init__(self, *, error: Exception | None = None) -> None:
        self.error = error
        self.sent: list[tuple[str, str, bytes | str | None]] = []

    async def post(
        self, channel: ChannelConfig, chat_id: str, text: str, photo: bytes | str | None
    ) -> str:
        if self.error is not None:
            raise self.error
        self.sent.append((chat_id, text, photo))
        return str(len(self.sent))


async def _shop(
    engine: AsyncEngine, *, channel: bool = True, owner_chat: bool = False
) -> uuid.UUID:
    tenant_id, _, _ = await create_user(engine)
    await make_channel(engine, tenant_id, type_="telegram", credentials={"token": TOKEN})
    async with engine.begin() as conn:
        if channel:
            await conn.execute(
                text(
                    "UPDATE tenants SET post_channel_chat_id = '-100777',"
                    " post_channel_title = 'Канал' WHERE id = :t"
                ),
                {"t": tenant_id},
            )
        if owner_chat:
            await conn.execute(
                text("UPDATE users SET telegram_chat_id = '555' WHERE tenant_id = :t"),
                {"t": tenant_id},
            )
    return tenant_id


async def _post(tenant_id: uuid.UUID, **values: Any) -> uuid.UUID:
    fields: dict[str, Any] = {
        "topic": "Привоз",
        "body": "Свежие пионы уже в магазине.",
        "hashtags": ["#пионы"],
        "platforms": ["telegram"],
        "status": "scheduled",
        "scheduled_at": datetime.now(UTC) - timedelta(seconds=5),
    }
    fields.update(values)
    async with tenant_session(tenant_id) as session:
        post = Post(tenant_id=tenant_id, **fields)
        session.add(post)
        await session.flush()
        return post.id


async def _load(tenant_id: uuid.UUID, post_id: uuid.UUID) -> Post:
    async with tenant_session(tenant_id) as session:
        post = await session.get(Post, post_id)
        assert post is not None
        session.expunge(post)
        return post


async def test_publishes_once_to_telegram_channel(owner_engine: AsyncEngine) -> None:
    tenant_id = await _shop(owner_engine)
    storage = MemoryStorage()
    await storage.put("posts/card.jpg", b"CARD", "image/jpeg")
    post_id = await _post(tenant_id, image_source="card", image_key="posts/card.jpg")
    poster = FakePoster()
    deps = PublishDeps(poster=poster, storage=storage)

    assert await process_post(tenant_id, post_id, deps) == "published"
    assert poster.sent == [("-100777", "Свежие пионы уже в магазине.\n\n#пионы", b"CARD")]
    post = await _load(tenant_id, post_id)
    assert (post.status, post.external_id, post.error) == ("published", "1", None)
    assert post.published_at is not None

    assert await process_post(tenant_id, post_id, deps) == "stopped"
    assert len(poster.sent) == 1


async def test_future_post_waits_and_failure_is_not_retried(owner_engine: AsyncEngine) -> None:
    tenant_id = await _shop(owner_engine)
    later = await _post(tenant_id, scheduled_at=datetime.now(UTC) + timedelta(hours=2))
    poster = FakePoster(error=ChannelError("telegram: forbidden"))
    deps = PublishDeps(poster=poster, storage=MemoryStorage())
    assert await process_post(tenant_id, later, deps) == "deferred"

    due = await _post(tenant_id)
    assert await process_post(tenant_id, due, deps) == "failed"
    post = await _load(tenant_id, due)
    assert (post.status, post.error) == ("failed", "telegram_failed")
    assert await process_post(tenant_id, due, deps) == "stopped"


async def test_unexpected_error_marks_post_uncertain(owner_engine: AsyncEngine) -> None:
    tenant_id = await _shop(owner_engine)
    post_id = await _post(tenant_id)
    deps = PublishDeps(poster=FakePoster(error=RuntimeError("boom")), storage=MemoryStorage())
    assert await process_post(tenant_id, post_id, deps) == "failed"
    assert (await _load(tenant_id, post_id)).error == "uncertain"


async def test_instagram_sends_reminder_to_owner(owner_engine: AsyncEngine) -> None:
    tenant_id = await _shop(owner_engine, channel=False, owner_chat=True)
    post_id = await _post(
        tenant_id,
        platforms=["instagram"],
        image_source="product",
        image_url="https://cdn.example.kz/p.jpg",
    )
    poster = FakePoster()
    assert (
        await process_post(tenant_id, post_id, PublishDeps(poster, MemoryStorage())) == "published"
    )
    [(chat, reminder, photo)] = poster.sent
    assert chat == "555"
    assert reminder.startswith("Пора выложить пост в Instagram")
    assert f"/posts?id={post_id}" in reminder
    assert "Свежие пионы уже в магазине." in reminder
    assert photo == "https://cdn.example.kz/p.jpg"
    post = await _load(tenant_id, post_id)
    assert post.reminded_at is not None
    assert post.external_id is None


async def test_missing_channel_fails_without_sending(owner_engine: AsyncEngine) -> None:
    tenant_id = await _shop(owner_engine, channel=False)
    post_id = await _post(tenant_id)
    poster = FakePoster()
    assert await process_post(tenant_id, post_id, PublishDeps(poster, MemoryStorage())) == "failed"
    assert poster.sent == []
    assert (await _load(tenant_id, post_id)).error == "telegram_not_connected"


async def test_due_posts_are_enqueued_and_stalled_marked(owner_engine: AsyncEngine) -> None:
    tenant_id = await _shop(owner_engine)
    due = await _post(tenant_id)
    stalled = await _post(tenant_id, status="publishing")
    async with tenant_session(tenant_id) as session:
        await session.execute(
            update(Post)
            .where(Post.id == stalled)
            .values(updated_at=datetime.now(UTC) - timedelta(minutes=30))
        )
    queue = RecordingQueue()
    await handle_due_posts(queue)
    assert (PUBLISH_POST, (str(tenant_id), str(due))) in queue.jobs
    post = await _load(tenant_id, stalled)
    assert (post.status, post.error) == ("failed", "uncertain")
