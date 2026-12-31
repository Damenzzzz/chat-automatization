import io
import uuid
from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.prompt import ASKS_PHOTO, NO_PHOTO_NOTE, PHOTO_NOTE
from app.agent.understand import Understanding
from app.channels.outbound import Outbound
from app.channels.types import OutgoingMessage, ProductCard
from app.channels.web import WebAdapter
from app.core.storage import MemoryStorage
from app.llm.fake import FakeLLM
from tests.agent_helpers import make_agent, make_conversation
from tests.channel_helpers import RecordingAdapter, make_channel
from tests.conftest import FakeSender, RecordingQueue, create_user, login
from tests.fake_ml import FakeML
from tests.test_catalog_ingest import _import, _products
from tests.test_channels_telegram import CONFIG as TELEGRAM
from tests.test_channels_telegram import FakeTelegram
from tests.test_channels_telegram import adapter_for as telegram_for
from tests.test_channels_whatsapp import CONFIG as WHATSAPP
from tests.test_channels_whatsapp import PHONE_ID, FakeGraph
from tests.test_channels_whatsapp import adapter_for as whatsapp_for

LINK = "https://shop.kz/rose.jpg"


def picture(color: str = "crimson", size: tuple[int, int] = (400, 300), fmt: str = "PNG") -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, fmt)
    return out.getvalue()


async def add_rose(
    engine: AsyncEngine, tenant_id: uuid.UUID, *, images: list[str] | None = None, stock: int = 3
) -> uuid.UUID:
    async with engine.begin() as conn:
        product_id: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO products (tenant_id, name, sku, price, stock, images)"
                " VALUES (:t, '101 красная роза', 'R-101', 89000, :s, :i) RETURNING id"
            ),
            {"t": tenant_id, "s": stock, "i": images or []},
        )
    return product_id


async def upload(client: AsyncClient, product_id: uuid.UUID, data: bytes) -> httpx.Response:
    return await client.put(f"/products/{product_id}/photo", files={"file": ("roza.png", data)})


async def test_owner_adds_replaces_and_removes_photo(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, storage: MemoryStorage
) -> None:
    product_id = await add_rose(owner_engine, owner, images=[LINK])
    assert (await client.get(f"/products/{product_id}")).json()["image"] == LINK

    first = await upload(client, product_id, picture(size=(3000, 2000)))
    assert first.status_code == 200, first.text
    path = first.json()["image"]
    assert path.startswith(f"/products/{product_id}/photo?v=")
    shown = await client.get(path)
    assert shown.headers["content-type"] == "image/jpeg"
    assert Image.open(io.BytesIO(shown.content)).size == (1600, 1067)

    second = await upload(client, product_id, picture("white"))
    assert second.json()["image"] != path
    assert len(storage.objects) == 1

    removed = await client.delete(f"/products/{product_id}/photo")
    assert removed.json()["image"] == LINK
    assert storage.objects == {}
    assert (await client.get(f"/products/{product_id}/photo")).status_code == 404


async def test_photo_must_be_real_image_and_product_must_exist(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, storage: MemoryStorage
) -> None:
    product_id = await add_rose(owner_engine, owner)
    fake = await upload(client, product_id, b"<html>not a photo</html>")
    assert (fake.status_code, fake.json()["detail"]) == (415, "image_invalid_type")
    assert (await upload(client, uuid.uuid4(), picture())).status_code == 404
    assert storage.objects == {}


async def test_manager_sees_photo_but_does_not_change_it(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, sender: FakeSender
) -> None:
    product_id = await add_rose(owner_engine, owner)
    await upload(client, product_id, picture())
    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)
    assert (await client.get(f"/products/{product_id}/photo")).status_code == 200
    assert (await upload(client, product_id, picture())).status_code == 403
    assert (await client.delete(f"/products/{product_id}/photo")).status_code == 403


async def test_other_shop_cannot_open_photo(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, sender: FakeSender
) -> None:
    product_id = await add_rose(owner_engine, owner)
    await upload(client, product_id, picture())
    _, _, phone = await create_user(owner_engine, tenant_name="Чужой")
    await login(client, sender, phone)
    assert (await client.get(f"/products/{product_id}/photo")).status_code == 404
    assert (await upload(client, product_id, picture())).status_code == 404


async def test_catalog_import_keeps_own_photo(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    storage: MemoryStorage,
    queue: RecordingQueue,
) -> None:
    product_id = await add_rose(owner_engine, owner)
    await upload(client, product_id, picture())
    key = (await _products(owner_engine, owner))["R101"].photo_key
    header = [
        "Артикул",
        "Наименование",
        "Цена, тг",
        "Остаток",
        "Категория",
        "Описание",
        "Фото",
        "Цвет",
    ]
    rows: list[list[Any]] = [
        header,
        ["R-101", "101 красная роза", 95000, 2, "Розы", "Свежие", LINK, "красный"],
    ]
    await _import(client, queue, storage, rows)
    row = (await _products(owner_engine, owner))["R101"]
    assert (row.price, row.photo_key) == (95000, key)


@pytest.mark.parametrize("channel", ["telegram", "web"])
async def test_buyer_asks_for_roses_and_gets_their_photo(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    storage: MemoryStorage,
    channel: str,
) -> None:
    product_id = await add_rose(owner_engine, owner)
    await upload(client, product_id, picture())
    _, conversation_id = await make_conversation(owner_engine, owner)
    channel_id = await make_channel(owner_engine, owner, type_=channel)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO ledger (tenant_id, type, amount_kzt) VALUES (:t, 'topup', 1000)"),
            {"t": owner},
        )
    adapter = RecordingAdapter()
    adapter.type = channel
    llm = FakeLLM(
        [
            Understanding(lang="ru", intent="product", complexity="low"),
            "Да, 101 красная роза есть в наличии, 89 000 ₸.",
        ]
    )
    agent, _ = await make_agent(
        llm=llm, ml=FakeML(), channels=Outbound({channel: adapter}), storage=storage
    )
    await agent.run(
        tenant_id=owner,
        conversation_id=conversation_id,
        text="Нужна 101 роза",
        channel=channel,
        channel_id=channel_id,
        customer_external_id="c1",
        external_id=uuid.uuid4().hex,
    )
    [(_, message)] = adapter.sent
    [card] = message.cards
    assert card.caption == "101 красная роза\n89 000 ₸"
    if channel == "telegram":
        [(stored, _)] = storage.objects.values()
        assert card.photo == stored
    else:
        assert card.photo is None
        assert card.image_url and card.image_url.startswith(f"products/{product_id}/photo?v=")
    assert PHOTO_NOTE not in llm.calls[-1].messages[-1].text


@pytest.mark.parametrize(
    ("images", "mark", "note"),
    [([LINK], "есть фото", PHOTO_NOTE), ([], "фото нет", NO_PHOTO_NOTE)],
)
async def test_bot_knows_which_products_have_photo_when_asked(
    owner_engine: AsyncEngine,
    client: AsyncClient,
    owner: uuid.UUID,
    images: list[str],
    mark: str,
    note: str,
) -> None:
    await add_rose(owner_engine, owner, images=images)
    _, conversation_id = await make_conversation(owner_engine, owner)
    llm = FakeLLM(
        [
            Understanding(lang="ru", intent="product", complexity="low"),
            "Вот 101 красная роза, 89 000 ₸.",
        ]
    )
    agent, _ = await make_agent(llm=llm, ml=FakeML())
    await agent.run(
        tenant_id=owner, conversation_id=conversation_id, text="Покажите фото роз", sandbox=True
    )
    prompt = llm.calls[-1].messages[-1].text
    assert f"в наличии 3 шт., {mark}" in prompt
    assert note in prompt


@pytest.mark.parametrize(
    ("said", "asks"),
    [
        ("а фото есть?", True),
        ("Покажите букет", True),
        ("как выглядит?", True),
        ("Суретін жіберіңізші", True),
        ("көрсетіңізші", True),
        ("Нужна 101 роза", False),
        ("Есть светофор?", False),
    ],
)
def test_photo_request_is_recognized(said: str, asks: bool) -> None:
    assert bool(ASKS_PHOTO.search(said)) is asks


async def test_sandbox_shows_cards_with_photo(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    app: Any,
    storage: MemoryStorage,
) -> None:
    from app.agent.runtime import get_agent

    product_id = await add_rose(owner_engine, owner)
    await upload(client, product_id, picture())
    llm = FakeLLM(
        [
            Understanding(lang="ru", intent="product", complexity="low"),
            "Да, 101 красная роза есть, 89 000 ₸.",
        ]
    )
    agent, _ = await make_agent(llm=llm, ml=FakeML(), storage=storage)
    app.dependency_overrides[get_agent] = lambda: agent
    response = await client.post(
        "/sandbox/chat", json={"message": "Нужна 101 роза", "session_id": uuid.uuid4().hex}
    )
    [card] = response.json()["cards"]
    assert (card["name"], card["price"], card["stock"]) == ("101 красная роза", 89000, 3)
    assert card["image"].startswith(f"/products/{product_id}/photo?v=")


async def test_site_chat_photo_is_public_only_while_product_is_on_sale(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    product_id = await add_rose(owner_engine, owner)
    await upload(client, product_id, picture())
    key = uuid.uuid4().hex
    await make_channel(
        owner_engine, owner, type_="web", secret=None, public_key=key, domain="pion.kz"
    )
    client.cookies.clear()
    shown = await client.get(f"/widget/{key}/products/{product_id}/photo")
    assert shown.status_code == 200
    assert shown.headers["cache-control"].startswith("public")
    assert (await client.get(f"/widget/no/products/{product_id}/photo")).status_code == 404
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE products SET is_active = false WHERE id = :i"), {"i": product_id}
        )
    assert (await client.get(f"/widget/{key}/products/{product_id}/photo")).status_code == 404


def own_card(link: str | None = None) -> OutgoingMessage:
    card = ProductCard(title="Р", caption="101 роза\n89 000 ₸", photo=b"JPEG", image_url=link)
    return OutgoingMessage(cards=[card])


async def test_telegram_gets_own_photo_as_file() -> None:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 7}})

    await telegram_for(answer).send(TELEGRAM, "5551", own_card())
    [request] = seen
    assert request.url.path.endswith("/sendPhoto")
    body = request.content.decode()
    assert "101 роза\n89 000 ₸" in body and "JPEG" in body and "5551" in body


async def test_telegram_sends_text_when_own_photo_is_rejected() -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/sendPhoto"):
            return httpx.Response(400, json={"ok": False, "error_code": 400, "description": "bad"})
        return fake(request)

    fake = FakeTelegram()
    await telegram_for(answer).send(TELEGRAM, "5551", own_card())
    assert [t["text"] for t in fake.named("sendMessage")] == ["101 роза\n89 000 ₸"]


async def test_whatsapp_uploads_own_photo_then_sends_it() -> None:
    fake = FakeGraph()

    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith(f"/{PHONE_ID}/media"):
            assert b"JPEG" in request.content
            return httpx.Response(200, json={"id": "MEDIA-1"})
        return fake(request)

    await whatsapp_for(answer).send(WHATSAPP, "77011112233", own_card())
    [body] = fake.bodies()
    assert body["image"] == {"id": "MEDIA-1", "caption": "101 роза\n89 000 ₸"}


@pytest.mark.parametrize("link", [LINK, None])
async def test_whatsapp_answers_even_if_upload_failed(link: str | None) -> None:
    fake = FakeGraph()

    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/media"):
            return httpx.Response(400, json={"error": {"code": 100, "message": "bad file"}})
        return fake(request)

    await whatsapp_for(answer).send(WHATSAPP, "77011112233", own_card(link))
    [body] = fake.bodies()
    if link:
        assert body["image"]["link"] == link
    else:
        assert body["text"]["body"] == "101 роза\n89 000 ₸"


def test_photo_bytes_never_reach_site_stream() -> None:
    assert WebAdapter.type == "web"
    assert "JPEG" not in own_card().model_dump_json()
