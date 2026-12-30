import json
import uuid
from typing import Any

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.tools import NOTIFY
from app.agent.understand import Understanding
from app.channels.outbound import Outbound
from app.channels.processor import Processor
from app.channels.web import WebAdapter, customer_id, sign_session, stream_key
from app.llm.fake import FakeLLM
from app.routers import widget
from tests.agent_helpers import make_agent
from tests.channel_helpers import make_channel
from tests.conftest import RecordingQueue, login
from tests.fake_ml import FakeML, make_shop

ORIGIN = "https://pion.kz"
SESSION = sign_session("session-token-0123456789abcd")
HEADERS = {"Origin": ORIGIN, "X-Widget-Session": SESSION}
PHONE = "8 701 123 45 67"


class Site:
    def __init__(self, client: AsyncClient, engine: AsyncEngine, tenant: uuid.UUID, key: str):
        self.client, self.engine, self.tenant, self.key = client, engine, tenant, key

    async def post(self, path: str, body: dict[str, Any], **headers: str) -> Response:
        return await self.client.post(
            f"/widget/{self.key}/{path}", json=body, headers={**HEADERS, **headers}
        )

    async def rows(self, sql: str) -> list[Any]:
        async with self.engine.connect() as conn:
            found = await conn.execute(text(f"{sql} WHERE tenant_id = :t"), {"t": self.tenant})
            return list(found.mappings())

    async def order(self, name: str = "Розовые пионы", **extra: Any) -> dict[str, Any]:
        rows = await self.rows("SELECT id, name, price FROM products")
        product = next(p for p in rows if p["name"] == name)
        return {
            "id": "order-000001",
            "product_id": str(product["id"]),
            "price": product["price"],
            "phone": PHONE,
            "name": "Айгуль",
            **extra,
        }


@pytest.fixture
async def site(client: AsyncClient, owner_engine: AsyncEngine) -> Site:
    tenant = await make_shop(
        owner_engine,
        [
            {"sku": "PN-1", "name": "Розовые пионы", "price": 32000, "stock": 5},
            {"sku": "PN-2", "name": "Белая гортензия", "price": 18000, "stock": 0},
            {"sku": None, "name": "Свадебный декор", "price": None, "stock": None},
        ],
    )
    key = uuid.uuid4().hex
    await make_channel(
        owner_engine, tenant, type_="web", secret=None, public_key=key, domain="pion.kz"
    )
    return Site(client, owner_engine, tenant, key)


async def ask(site: Site, queue: RecordingQueue, redis: Any, llm: FakeLLM, question: str) -> Any:
    await site.post("messages", {"id": uuid.uuid4().hex, "text": question})
    outbound = Outbound({"web": WebAdapter()})
    agent, agent_queue = await make_agent(llm=llm, ml=FakeML(), channels=outbound)
    args: Any = queue.jobs[-1][1]
    await Processor(redis, agent_queue, agent, outbound).flush(*args)
    entries = await redis.xrevrange(stream_key(args[1], customer_id(SESSION)), count=1)
    return json.loads(entries[0][1]["data"])


async def test_cards_carry_product_data_from_database(
    site: Site, queue: RecordingQueue, redis: Any
) -> None:
    photo = "https://cdn.pion.kz/1.jpg"
    async with site.engine.begin() as conn:
        await conn.execute(
            text("UPDATE products SET images = :i WHERE sku = 'PN-1' AND tenant_id = :t"),
            {"i": ["http://plain.kz/0.jpg", photo], "t": site.tenant},
        )
    llm = FakeLLM(
        [
            Understanding(lang="ru", intent="product", complexity="low"),
            "Розовые пионы стоят 32 000 ₸.",
        ]
    )
    event = await ask(site, queue, redis, llm, "Есть розовые пионы?")
    (card,) = event["cards"]
    assert (card["title"], card["price"], card["stock"]) == ("Розовые пионы", 32000, 5)
    assert card["image_url"] == photo
    products = await site.rows("SELECT id FROM products")
    assert card["product_id"] in {str(p["id"]) for p in products}


async def test_order_becomes_ordinary_lead(site: Site, queue: RecordingQueue) -> None:
    response = await site.post("orders", await site.order(qty=2, comment="К 18:00"))
    assert response.status_code == 201, response.text
    assert response.headers["access-control-allow-origin"] == ORIGIN
    (lead,) = await site.rows("SELECT * FROM leads")
    assert response.json() == {
        "number": str(lead["id"])[:8],
        "total_kzt": 64000,
        "repeated": False,
    }
    assert lead["total_kzt"] == 64000
    assert (lead["contact_name"], lead["contact_phone"]) == ("Айгуль", "+77011234567")
    assert (lead["comment"], lead["status"]) == ("К 18:00", "new")
    assert lead["items"] == [{"sku": "PN-1", "name": "Розовые пионы", "qty": 2, "price": 32000}]
    (message,) = await site.rows("SELECT role, content, conversation_id FROM messages")
    assert message["role"] == "customer"
    assert message["conversation_id"] == lead["conversation_id"]
    assert "Розовые пионы" in message["content"]
    (customer,) = await site.rows("SELECT name, phone FROM customers")
    assert (customer["name"], customer["phone"]) == ("Айгуль", "+77011234567")

    assert [name for name, _ in queue.jobs].count(NOTIFY) == 1
    for private in ("Айгуль", "7011234567", "18:00"):
        assert private not in repr(queue.jobs)


async def test_repeated_order_returns_same_lead(site: Site, queue: RecordingQueue) -> None:
    body = await site.order()
    first = await site.post("orders", body)
    async with site.engine.begin() as conn:
        await conn.execute(text("UPDATE leads SET status = 'done'"))
    again = await site.post("orders", body)
    assert again.json() == {**first.json(), "repeated": True}
    assert len(await site.rows("SELECT id FROM leads")) == 1
    assert len(await site.rows("SELECT id FROM messages")) == 1
    assert [name for name, _ in queue.jobs].count(NOTIFY) == 1


async def test_price_and_stock_are_checked_on_server(site: Site) -> None:
    stale = await site.post("orders", await site.order(price=1))
    assert stale.status_code == 409
    assert stale.json() == {"detail": "price_changed", "price": 32000}
    many = await site.post("orders", await site.order(qty=6))
    assert many.json() == {"detail": "not_enough_stock", "stock": 5}
    gone = await site.post("orders", await site.order("Белая гортензия"))
    assert gone.json() == {"detail": "not_enough_stock", "stock": 0}
    unknown = await site.post("orders", await site.order(product_id=str(uuid.uuid4())))
    assert unknown.json() == {"detail": "product_unavailable"}
    assert await site.rows("SELECT id FROM leads") == []


async def test_foreign_shop_product_is_invisible(site: Site, owner_engine: AsyncEngine) -> None:
    await make_shop(owner_engine, [{"sku": "X", "name": "Чужой", "price": 1}])
    async with owner_engine.connect() as conn:
        foreign = await conn.scalar(text("SELECT id FROM products WHERE name = 'Чужой' LIMIT 1"))
    response = await site.post("orders", await site.order(product_id=str(foreign), price=1))
    assert response.json() == {"detail": "product_unavailable"}


async def test_order_without_price_has_no_total(site: Site) -> None:
    response = await site.post("orders", await site.order("Свадебный декор"))
    assert response.status_code == 201
    assert response.json()["total_kzt"] is None


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"phone": "123"}, "phone_invalid"),
        ({"phone": "+1 202 555 01 23"}, "phone_invalid"),
        ({"qty": 0}, "form_invalid"),
        ({"comment": "я" * 501}, "form_invalid"),
        ({"product_id": "1"}, "form_invalid"),
    ],
)
async def test_bad_order_is_rejected(site: Site, change: dict[str, Any], code: str) -> None:
    response = await site.post("orders", await site.order(**change))
    assert response.status_code == 422
    assert response.json() == {"detail": code}
    assert response.headers["access-control-allow-origin"] == ORIGIN
    assert await site.rows("SELECT id FROM leads") == []


@pytest.mark.parametrize("path", ["orders", "contact", "rating"])
async def test_forms_need_origin_and_session(site: Site, path: str) -> None:
    evil = await site.post(path, {}, Origin="https://evil.kz")
    assert evil.status_code == 403
    assert "access-control-allow-origin" not in evil.headers
    self_made = {"X-Widget-Session": "self-made-session-0123456789.AAAAAAAAAAAAAAAAAAAAAA"}
    assert (await site.post(path, {}, **self_made)).status_code == 400


async def test_forms_have_own_hourly_limit(site: Site, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(widget, "FORMS_PER_HOUR", 2)
    body = {"phone": PHONE}
    codes = [
        (await site.post("contact", {"id": f"contact-{i:04}", **body})).status_code
        for i in range(3)
    ]
    assert codes == [201, 201, 429]


async def test_suspended_shop_takes_no_orders(site: Site) -> None:
    async with site.engine.begin() as conn:
        await conn.execute(
            text("UPDATE tenants SET status = 'suspended' WHERE id = :t"), {"t": site.tenant}
        )
    response = await site.post("orders", await site.order())
    assert response.json() == {"detail": "shop_unavailable"}


async def test_contact_becomes_waiting_dialog(site: Site, queue: RecordingQueue) -> None:
    body = {"id": "contact-0001", "phone": PHONE, "name": "Айгуль", "comment": "Есть розы?"}
    assert (await site.post("contact", body)).status_code == 201
    assert (await site.post("contact", body)).status_code == 201
    (dialog,) = await site.rows("SELECT mode FROM conversations")
    assert dialog["mode"] == "human"
    (message,) = await site.rows("SELECT role, content FROM messages")
    assert message["role"] == "customer"
    assert "+77011234567" in message["content"]
    assert "Есть розы?" in message["content"]
    assert await site.rows("SELECT id FROM leads") == []
    ((name, args),) = queue.jobs
    assert (name, args[1]) == (NOTIFY, "customer_message")
    assert "7011234567" not in repr(args)


async def test_bot_knows_about_order_in_next_reply(
    site: Site, queue: RecordingQueue, redis: Any
) -> None:
    number = (await site.post("orders", await site.order(qty=2))).json()["number"]
    llm = FakeLLM(
        [
            Understanding(lang="ru", intent="order", complexity="low"),
            f"Заявка №{number} на 64 000 ₸ уже у менеджера.",
        ]
    )
    event = await ask(site, queue, redis, llm, "Мой заказ принят?")
    assert event["text"] == f"Заявка №{number} на 64 000 ₸ уже у менеджера."
    prompt = llm.calls[-1].messages[-1].text
    assert f"Покупатель уже оформил заявку №{number}: «Розовые пионы» × 2" in prompt


async def test_rating_needs_answer_and_is_shown_in_dialog(
    site: Site, queue: RecordingQueue, redis: Any, client: AsyncClient, sender: Any
) -> None:
    early = await site.post("rating", {"helpful": True})
    assert early.status_code == 404
    await ask(site, queue, redis, FakeLLM(["Здравствуйте!"]), "привет")
    assert (await site.post("rating", {"helpful": True})).status_code == 200
    assert (await site.post("rating", {"helpful": False})).status_code == 200
    (dialog,) = await site.rows("SELECT id, helpful, rated_at FROM conversations")
    assert dialog["helpful"] is False
    assert dialog["rated_at"] is not None

    async with site.engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO users (tenant_id, role, phone) VALUES (:t, 'owner', '+77005550101')"),
            {"t": site.tenant},
        )
    await login(client, sender, "+77005550101")
    detail = await client.get(f"/conversations/{dialog['id']}")
    assert detail.json()["helpful"] is False
