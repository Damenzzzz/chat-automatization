import json
import logging
import uuid
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.look import PhotoItem, PhotoLook
from app.channels.gateway import FLUSH, buffer_key, customer_key
from app.channels.outbound import Outbound
from app.channels.processor import Processor
from app.channels.registry import get_adapters
from app.channels.web import customer_id, sign_session
from app.core.images import PHOTO_MAX_BYTES
from app.core.storage import MemoryStorage
from app.llm import get_llm
from app.llm.fake import FakeLLM
from app.mlclient import get_ml_client
from app.photos import save_photo
from app.routers import widget
from tests.agent_helpers import make_agent, make_conversation
from tests.channel_helpers import make_channel
from tests.conftest import FakeSender, RecordingQueue, create_user, login
from tests.fake_ml import FakeML
from tests.test_photos import jpeg

ORIGIN = "https://pion.kz"
SESSION = sign_session("session-token-0123456789abcd")
HEADERS = {"Origin": ORIGIN, "X-Widget-Session": SESSION}


@pytest.fixture
async def shop(owner_engine: AsyncEngine, client: AsyncClient) -> tuple[uuid.UUID, uuid.UUID, str]:
    tenant_id, _ = await make_conversation(owner_engine)
    key = uuid.uuid4().hex
    channel_id = await make_channel(
        owner_engine, tenant_id, type_="web", secret=None, public_key=key, domain="pion.kz"
    )
    return tenant_id, channel_id, key


async def send(client: AsyncClient, key: str, data: bytes | None = None, **fields: str) -> Any:
    form = {"id": "message-0001", **fields}
    files = {"file": ("IMG_1.jpg", jpeg() if data is None else data, "image/jpeg")}
    return await client.post(f"/widget/{key}/photos", data=form, files=files, headers=HEADERS)


async def flush(redis: Any, queue: RecordingQueue, storage: MemoryStorage, llm: FakeLLM) -> str:
    agent, _ = await make_agent(llm=llm, channels=Outbound(get_adapters()), storage=storage)
    processor = Processor(redis, queue, agent, Outbound(get_adapters()))
    args: Any = next(args for name, args in queue.jobs if name == FLUSH)
    return await processor.flush(*args)


async def test_site_photo_reaches_bot_and_cabinet(
    client: AsyncClient,
    shop: tuple[uuid.UUID, uuid.UUID, str],
    redis: Any,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
    sender: FakeSender,
    caplog: pytest.LogCaptureFixture,
) -> None:
    tenant_id, channel_id, key = shop
    caplog.set_level(logging.DEBUG)

    response = await send(
        client,
        key,
        text="есть такое?",
        page_url="https://pion.kz/catalog?utm=1",
        page_title="Каталог",
    )

    assert response.status_code == 202, response.text
    assert response.headers["access-control-allow-origin"] == ORIGIN
    [stored_key] = storage.objects
    assert stored_key.startswith(f"photos/{tenant_id}/")
    [(_, args)] = queue.jobs
    assert "есть такое" not in str(args) and "photo" not in str(args)
    assert "есть такое" not in caplog.text
    raw = await redis.lindex(buffer_key(channel_id, customer_key(customer_id(SESSION))), 0)
    assert json.loads(raw)["page"]["url"] == "https://pion.kz/catalog"

    look = PhotoLook(photos=[PhotoItem(shot="product", title="Букет пионов", search_query="пионы")])
    assert await flush(redis, queue, storage, FakeLLM([look, "Такого букета нет."])) == "done"

    _, _, phone = await create_user(owner_engine, tenant_id=tenant_id)
    await login(client, sender, phone)
    listed = (await client.get("/conversations")).json()["items"]
    dialog = next(c for c in listed if c["preview"] == "Такого букета нет.")
    detail = (await client.get(f"/conversations/{dialog['id']}")).json()
    question = next(m for m in detail["messages"] if m["role"] == "customer")
    [photo] = question["photos"]
    assert question["content"] == "есть такое?"
    assert photo["alt"] == "Букет пионов" and photo["problem"] is None

    url = f"/conversations/{dialog['id']}/photos/{photo['id']}"
    picture = await client.get(url)
    assert picture.status_code == 200
    assert picture.headers["content-type"] == "image/jpeg"
    assert picture.headers["x-content-type-options"] == "nosniff"
    assert picture.headers["cache-control"].startswith("private")
    assert picture.content == storage.objects[stored_key][0]

    client.cookies.clear()
    assert (await client.get(url)).status_code == 401
    _, _, stranger = await create_user(owner_engine)
    await login(client, sender, stranger)
    assert (await client.get(url)).status_code == 404


async def test_repeated_site_photo_is_accepted_once(
    client: AsyncClient, shop: tuple[uuid.UUID, uuid.UUID, str], storage: MemoryStorage
) -> None:
    first, second = await send(client, shop[2]), await send(client, shop[2])
    assert (first.json(), second.json()) == ({"accepted": True}, {"accepted": False})
    assert len(storage.objects) == 1


@pytest.mark.parametrize(
    ("data", "code", "detail"),
    [
        (b"<svg onload=alert(1)>", 415, "image_invalid_type"),
        (b"", 415, "image_empty"),
        (b"\xff" * (PHOTO_MAX_BYTES + 1), 413, "image_too_large"),
        (b"\xff" * (PHOTO_MAX_BYTES + 100_000), 413, "body_too_large"),
    ],
)
async def test_bad_site_photo_is_rejected(
    client: AsyncClient,
    shop: tuple[uuid.UUID, uuid.UUID, str],
    storage: MemoryStorage,
    queue: RecordingQueue,
    data: bytes,
    code: int,
    detail: str,
) -> None:
    response = await send(client, shop[2], data)
    assert (response.status_code, response.json()["detail"]) == (code, detail)
    assert response.headers["access-control-allow-origin"] == ORIGIN
    assert not storage.objects and not queue.jobs


async def test_site_photo_needs_file_id_and_session(
    client: AsyncClient, shop: tuple[uuid.UUID, uuid.UUID, str]
) -> None:
    url = f"/widget/{shop[2]}/photos"
    no_file = await client.post(url, files={"id": (None, "message-0001")}, headers=HEADERS)
    assert (no_file.status_code, no_file.json()["detail"]) == (422, "photo_missing")
    assert (await send(client, shop[2], id="x")).status_code == 422
    forged = {**HEADERS, "X-Widget-Session": SESSION[:-1] + ("A" if SESSION[-1] != "A" else "B")}
    files = {"file": ("a.jpg", jpeg(), "image/jpeg")}
    assert (await client.post(url, files=files, headers=forged)).status_code == 400


async def test_site_photos_have_own_limit(
    client: AsyncClient,
    shop: tuple[uuid.UUID, uuid.UUID, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(widget, "PHOTOS_PER_HOUR", 2)
    codes = [(await send(client, shop[2], id=f"message-000{n}")).status_code for n in range(3)]
    assert codes == [202, 202, 429]


async def test_expired_and_failed_photos_are_explained(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, storage: MemoryStorage
) -> None:
    _, conversation_id = await make_conversation(owner_engine, owner)
    gone = {"kind": "image", "photo_id": str(uuid.uuid4()), "shot": "receipt"}
    failed = {"kind": "image", "file_id": "f", "error": "image_too_large"}
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, media)"
                " VALUES (:t, :c, 'customer', CAST(:m AS jsonb))"
            ),
            {"t": owner, "c": conversation_id, "m": json.dumps({"items": [gone, failed]})},
        )

    detail = (await client.get(f"/conversations/{conversation_id}")).json()

    photos = detail["messages"][0]["photos"]
    assert [(p["id"], p["problem"]) for p in photos] == [(None, "expired"), (None, "failed")]
    assert photos[0]["alt"] == "Чек об оплате"
    assert detail["preview"] is None and detail["preview_photo"] is True


async def test_photo_belongs_to_its_dialog(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, storage: MemoryStorage
) -> None:
    _, conversation_id = await make_conversation(owner_engine, owner)
    _, other = await make_conversation(owner_engine, owner)
    photo_id = uuid.uuid4()
    await save_photo(storage, owner, photo_id, jpeg(), conversation_id)
    assert (await client.get(f"/conversations/{conversation_id}/photos/{photo_id}")).is_success
    assert (await client.get(f"/conversations/{other}/photos/{photo_id}")).status_code == 404
    storage.objects.clear()
    lost = await client.get(f"/conversations/{conversation_id}/photos/{photo_id}")
    assert (lost.status_code, lost.json()["detail"]) == (503, "storage_unavailable")


async def test_sandbox_answers_photo_without_charge(
    app: FastAPI,
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    storage: MemoryStorage,
) -> None:
    look = PhotoLook(photos=[PhotoItem(shot="receipt")])
    app.dependency_overrides[get_llm] = lambda: FakeLLM([look])
    app.dependency_overrides[get_ml_client] = lambda: FakeML()
    form = {"session_id": "s1", "message": "вот чек"}

    response = await client.post(
        "/sandbox/photo", data=form, files={"file": ("a.png", jpeg(), "image/png")}
    )

    assert response.status_code == 200, response.text
    assert "проверит оплату" in response.json()["reply"]
    assert [s["node"] for s in response.json()["trace"]][1:4] == [
        "receive_photos",
        "guard_in",
        "look",
    ]
    assert len(storage.objects) == 1
    async with owner_engine.connect() as conn:
        spent = await conn.scalar(
            text("SELECT count(*) FROM ledger WHERE tenant_id = :t"), {"t": owner}
        )
    assert spent == 0
    bad = await client.post("/sandbox/photo", data=form, files={"file": ("a.png", b"GIF89a")})
    assert (bad.status_code, bad.json()["detail"]) == (415, "image_invalid_type")
