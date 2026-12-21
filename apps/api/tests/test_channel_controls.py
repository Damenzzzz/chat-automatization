import hashlib
import hmac
import json
import uuid
from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.understand import Understanding
from app.channels.gateway import Gateway
from app.channels.outbound import Outbound
from app.channels.processor import Processor
from app.channels.registry import get_adapters
from app.channels.store import load_channel
from app.channels.telegram import TelegramAdapter
from app.core.config import get_settings
from app.llm.fake import FakeLLM
from app.routers.conversations import get_outbound
from tests.agent_helpers import make_agent
from tests.channel_helpers import RecordingAdapter, incoming, make_channel
from tests.conftest import FakeSender, RecordingQueue, create_user, login
from tests.fake_ml import make_shop


async def test_patch_channel_renames_pauses_and_resumes(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await make_channel(
        owner_engine, owner, type_="telegram", credentials={"token": "t"}
    )

    renamed = await client.patch(f"/channels/{channel_id}", json={"name": "  Основной бот  "})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Основной бот"
    assert renamed.json()["paused"] is False

    paused = await client.patch(f"/channels/{channel_id}", json={"paused": True})
    assert paused.status_code == 200
    assert paused.json()["paused"] is True
    assert paused.json()["name"] == "Основной бот"

    [listed] = (await client.get("/channels")).json()
    assert listed["paused"] is True
    assert listed["name"] == "Основной бот"

    resumed = await client.patch(f"/channels/{channel_id}", json={"paused": False})
    assert resumed.status_code == 200
    assert resumed.json()["paused"] is False


async def test_patch_channel_rejects_empty_name(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await make_channel(owner_engine, owner, type_="web", domain="pion.kz")
    blank = await client.patch(f"/channels/{channel_id}", json={"name": "   "})
    assert blank.status_code == 422


async def test_patch_channel_respects_roles_and_tenant_isolation(
    client: AsyncClient,
    owner: uuid.UUID,
    sender: FakeSender,
    owner_engine: AsyncEngine,
) -> None:
    own_channel = await make_channel(owner_engine, owner, type_="web", domain="own.kz")
    other_tenant, _, _ = await create_user(owner_engine, tenant_name="Чужой")
    foreign_channel = await make_channel(owner_engine, other_tenant, type_="web", domain="other.kz")

    assert (
        await client.patch(f"/channels/{foreign_channel}", json={"paused": True})
    ).status_code == 404

    _, _, manager_phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, manager_phone)
    assert (
        await client.patch(f"/channels/{own_channel}", json={"paused": True})
    ).status_code == 403


async def test_patch_channel_is_blocked_in_demo(
    client: AsyncClient,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    assert (await client.post("/demo/login")).status_code == 200
    me = (await client.get("/me")).json()
    channel_id = await make_channel(
        owner_engine, uuid.UUID(me["tenant_id"]), type_="web", domain="demo.kz"
    )
    response = await client.patch(f"/channels/{channel_id}", json={"paused": True})
    assert response.status_code == 403
    assert response.json()["detail"] == "demo_read_only"


async def test_disabled_channel_is_hidden_from_list_and_patch(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await make_channel(
        owner_engine, owner, type_="telegram", credentials={"token": "t"}
    )
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE channels SET status = 'disabled' WHERE id = :id"), {"id": channel_id}
        )
    assert (await client.get("/channels")).json() == []
    assert (await client.patch(f"/channels/{channel_id}", json={"paused": True})).status_code == 404
    assert (await client.post(f"/channels/{channel_id}/check")).status_code == 404


async def _flush(
    channel_id: uuid.UUID,
    redis: Any,
    *,
    llm: Any = None,
    adapter: RecordingAdapter | None = None,
    external_id: str = "m1",
    customer: str = "c1",
    text_body: str = "есть пионы?",
) -> tuple[str, RecordingAdapter, RecordingQueue, FakeLLM]:
    queue = RecordingQueue()
    channel = await load_channel(channel_id)
    assert channel is not None
    gateway = Gateway(redis, queue)
    await gateway.accept(channel, incoming(channel_id, external_id, text_body, customer=customer))
    _, args = queue.jobs[-1]
    tenant_id, ch_id, key, seq = args
    used_adapter = adapter or RecordingAdapter()
    used_llm = llm if llm is not None else FakeLLM([])
    outbound = Outbound({channel.type: used_adapter})
    agent, notify_queue = await make_agent(llm=used_llm, channels=outbound)
    processor = Processor(redis, notify_queue, agent, outbound)
    outcome = await processor.flush(str(tenant_id), str(ch_id), str(key), int(str(seq)))
    return outcome, used_adapter, notify_queue, used_llm


async def test_paused_channel_saves_message_without_bot_reply_or_charge_and_manager_replies(
    app: Any,
    client: AsyncClient,
    sender: FakeSender,
    owner_engine: AsyncEngine,
    redis: Any,
) -> None:
    tenant_id = await make_shop(
        owner_engine, [{"sku": "PN-1", "name": "Белые пионы", "price": 52000, "stock": 3}]
    )
    _, _, phone = await create_user(owner_engine, tenant_id=tenant_id)
    await login(client, sender, phone)
    channel_id = await make_channel(
        owner_engine, tenant_id, type_="telegram", credentials={"token": "t"}
    )

    assert (await client.patch(f"/channels/{channel_id}", json={"paused": True})).status_code == 200

    llm = FakeLLM([Understanding(lang="ru", intent="smalltalk", complexity="low"), "Привет!"])
    outcome, adapter, notify_queue, _ = await _flush(channel_id, redis, llm=llm)
    assert outcome == "done"
    assert llm.calls == []
    assert adapter.sent == []
    assert [name for name, _ in notify_queue.jobs] == ["notify_manager"]

    async with owner_engine.connect() as conn:
        charges = await conn.scalar(
            text("SELECT count(*) FROM ledger WHERE tenant_id = :t AND type = 'charge'"),
            {"t": tenant_id},
        )
        mode = await conn.scalar(
            text("SELECT mode FROM conversations WHERE tenant_id = :t"), {"t": tenant_id}
        )
    assert charges == 0
    assert mode == "bot"

    dialogs = (await client.get("/conversations")).json()["items"]
    assert len(dialogs) == 1
    assert dialogs[0]["preview"] == "есть пионы?"

    manager_adapter = RecordingAdapter()
    app.dependency_overrides[get_outbound] = lambda: Outbound({"telegram": manager_adapter})
    reply = await client.post(
        f"/conversations/{dialogs[0]['id']}/reply", json={"text": "Скоро подскажу"}
    )
    assert reply.status_code == 201
    assert reply.json()["delivered"] is True
    assert manager_adapter.sent[0][1].text == "Скоро подскажу"

    # Возобновление канала возвращает ответы бота и списания
    assert (await client.post(f"/conversations/{dialogs[0]['id']}/release")).status_code == 200
    assert (
        await client.patch(f"/channels/{channel_id}", json={"paused": False})
    ).status_code == 200
    outcome2, adapter2, _, llm2 = await _flush(
        channel_id,
        redis,
        llm=FakeLLM(
            [Understanding(lang="ru", intent="smalltalk", complexity="low"), "Рады помочь"]
        ),
        external_id="m2",
    )
    assert outcome2 == "done"
    assert len(llm2.calls) == 2
    assert adapter2.sent[0][1].text == "Рады помочь"
    async with owner_engine.connect() as conn:
        charges2 = await conn.scalar(
            text("SELECT count(*) FROM ledger WHERE tenant_id = :t AND type = 'charge'"),
            {"t": tenant_id},
        )
    assert charges2 == 1


async def test_pausing_one_channel_keeps_other_channels_working(
    client: AsyncClient,
    sender: FakeSender,
    owner_engine: AsyncEngine,
    redis: Any,
) -> None:
    tenant_id = await make_shop(owner_engine, [])
    _, _, phone = await create_user(owner_engine, tenant_id=tenant_id)
    await login(client, sender, phone)
    paused_tg = await make_channel(
        owner_engine, tenant_id, type_="telegram", credentials={"token": "t"}
    )
    active_web = await make_channel(owner_engine, tenant_id, type_="web", domain="pion.kz")
    assert (await client.patch(f"/channels/{paused_tg}", json={"paused": True})).status_code == 200

    outcome, adapter, _, _ = await _flush(
        active_web,
        redis,
        llm=FakeLLM([Understanding(lang="ru", intent="smalltalk", complexity="low"), "Работаем!"]),
        external_id="w1",
        customer="web-c1",
    )
    assert outcome == "done"
    assert adapter.sent[0][1].text == "Работаем!"


async def test_paused_channel_blocks_give_up_emergency_reply(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    tenant_id = await make_shop(owner_engine, [])
    channel_id = await make_channel(
        owner_engine, tenant_id, type_="telegram", credentials={"token": "t"}
    )
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE channels SET paused = true WHERE id = :id"), {"id": channel_id}
        )
    channel = await load_channel(channel_id)
    assert channel is not None
    queue = RecordingQueue()
    await Gateway(redis, queue).accept(channel, incoming(channel_id, "m-fail", "помогите"))
    _, args = queue.jobs[-1]
    _, ch_id, key, _ = args
    adapter = RecordingAdapter()
    outbound = Outbound({"telegram": adapter})
    agent, notify_queue = await make_agent(channels=outbound)
    processor = Processor(redis, notify_queue, agent, outbound)

    await processor.give_up(str(ch_id), str(key))
    assert adapter.sent == []
    async with owner_engine.connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT role, content FROM messages WHERE tenant_id = :t"),
                {"t": tenant_id},
            )
        ).all()
    assert [(r.role, r.content) for r in rows] == [("customer", "помогите")]


TG_TOKEN = "123456:AAFakeTokenForDisconnect_abcdefgh"
WA_SECRET = "0123456789abcdef0123456789abcdef"


class FakeTg:
    def __init__(self, bot_id: int | None = None, *, fail_delete: bool = False) -> None:
        self.bot_id = bot_id or (uuid.uuid4().int % 10**12)
        self.fail_delete = fail_delete
        self.methods: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        self.methods.append(method)
        if method == "deleteWebhook" and self.fail_delete:
            raise httpx.ConnectError(f"cannot reach {request.url}")
        result: Any = (
            {"id": self.bot_id, "is_bot": True, "username": "pion_bot"}
            if method == "getMe"
            else True
        )
        return httpx.Response(200, json={"ok": True, "result": result})


def _tg_adapter(fake: FakeTg) -> TelegramAdapter:
    async def no_sleep(_: float) -> None:
        return None

    return TelegramAdapter(httpx.MockTransport(fake), sleep=no_sleep)


async def test_disconnect_telegram_clears_keys_keeps_history_and_allows_reconnect(
    app: Any,
    client: AsyncClient,
    sender: FakeSender,
    owner_engine: AsyncEngine,
    redis: Any,
    queue: RecordingQueue,
) -> None:
    tenant_id = await make_shop(owner_engine, [])
    _, _, phone = await create_user(owner_engine, tenant_id=tenant_id)
    await login(client, sender, phone)
    fake = FakeTg()
    app.dependency_overrides[get_adapters] = lambda: {"telegram": _tg_adapter(fake)}

    created = (await client.post("/channels/telegram", json={"token": TG_TOKEN})).json()
    channel_id = uuid.UUID(created["id"])
    llm = FakeLLM(["Здравствуйте!"])
    assert (await _flush(channel_id, redis, llm=llm, external_id="msg-hist", text_body="привет"))[
        0
    ] == "done"

    deleted = await client.delete(f"/channels/{channel_id}")
    assert deleted.status_code == 204
    assert "deleteWebhook" in fake.methods
    assert (await client.get("/channels")).json() == []
    assert (await client.delete(f"/channels/{channel_id}")).status_code == 404

    async with owner_engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT status, paused, name, credentials_enc, webhook_secret,"
                    " public_key, external_id, domain FROM channels WHERE id = :id"
                ),
                {"id": channel_id},
            )
        ).one()
    assert row.status == "disabled"
    assert row.paused is False
    assert row.name == "@pion_bot"
    assert row.credentials_enc is None
    assert row.webhook_secret is None
    assert row.public_key is None
    assert row.external_id is None
    assert row.domain is None

    # История диалога сохранена, но ответить в отключённый канал нельзя
    dialogs = (await client.get("/conversations")).json()["items"]
    assert len(dialogs) == 1
    assert dialogs[0]["channel_name"] == "@pion_bot"
    detail = (await client.get(f"/conversations/{dialogs[0]['id']}")).json()
    assert [m["content"] for m in detail["messages"]] == ["привет", "Здравствуйте!"]
    reply = await client.post(
        f"/conversations/{dialogs[0]['id']}/reply", json={"text": "Здравствуйте"}
    )
    assert reply.status_code == 409
    assert reply.json()["detail"] == "channel_disabled"

    # Входящий вебхук отвечает 404, как для неизвестного канала
    unknown_resp = await client.post(f"/webhooks/telegram/{uuid.uuid4()}", json={"update_id": 1})
    disabled_resp = await client.post(
        f"/webhooks/telegram/{channel_id}",
        json={"update_id": 2},
        headers={"X-Telegram-Bot-Api-Secret-Token": "old-secret"},
    )
    assert disabled_resp.status_code == unknown_resp.status_code == 404
    assert disabled_resp.json() == unknown_resp.json()
    assert queue.jobs == []

    # Повторное подключение того же бота работает в этом же и другом магазине
    reconnected = await client.post("/channels/telegram", json={"token": TG_TOKEN})
    assert reconnected.status_code == 201
    assert reconnected.json()["id"] != str(channel_id)

    assert (await client.delete(f"/channels/{reconnected.json()['id']}")).status_code == 204
    _, _, other_phone = await create_user(owner_engine, tenant_name="Второй")
    await login(client, sender, other_phone)
    other_connected = await client.post("/channels/telegram", json={"token": TG_TOKEN})
    assert other_connected.status_code == 201


async def test_disconnect_telegram_ignores_network_error(
    app: Any,
    client: AsyncClient,
    owner: uuid.UUID,
) -> None:
    fake = FakeTg(fail_delete=True)
    app.dependency_overrides[get_adapters] = lambda: {"telegram": _tg_adapter(fake)}
    created = (await client.post("/channels/telegram", json={"token": TG_TOKEN})).json()

    deleted = await client.delete(f"/channels/{created['id']}")
    assert deleted.status_code == 204
    assert "deleteWebhook" in fake.methods
    assert (await client.get("/channels")).json() == []


async def test_disconnect_whatsapp_and_web_allows_reconnect_and_hides_endpoints(
    client: AsyncClient,
    owner: uuid.UUID,
    sender: FakeSender,
    owner_engine: AsyncEngine,
    queue: RecordingQueue,
) -> None:
    wa_payload = {
        "phone_number_id": "106540352242999",
        "waba_id": "102290129340398",
        "access_token": "EAAFakeAccessTokenForTestsOnly1234567890",
        "app_secret": WA_SECRET,
    }
    wa = (await client.post("/channels/whatsapp", json=wa_payload)).json()
    web = (await client.post("/channels/web", json={"domain": "pion.kz"})).json()

    assert (await client.delete(f"/channels/{wa['id']}")).status_code == 204
    assert (await client.delete(f"/channels/{web['id']}")).status_code == 204

    body = json.dumps({"object": "whatsapp_business_account", "entry": []}).encode()
    sig = "sha256=" + hmac.new(WA_SECRET.encode(), body, hashlib.sha256).hexdigest()
    assert (
        await client.post(
            f"/webhooks/whatsapp/{wa['id']}",
            content=body,
            headers={"X-Hub-Signature-256": sig},
        )
    ).status_code == 404
    assert (
        await client.get(
            f"/webhooks/whatsapp/{wa['id']}",
            params={"hub.mode": "subscribe", "hub.verify_token": wa["verify_token"]},
        )
    ).status_code == 404
    assert (
        await client.post(
            f"/widget/{web['public_key']}/messages",
            json={"id": "msg-00001", "text": "привет"},
            headers={"Origin": "https://pion.kz"},
        )
    ).status_code == 404
    assert (
        await client.post(
            f"/widget/{web['public_key']}/session",
            headers={"Origin": "https://pion.kz"},
        )
    ).status_code == 404
    assert queue.jobs == []

    # Повторное подключение номера WhatsApp и домена работает
    wa_again = await client.post("/channels/whatsapp", json=wa_payload)
    web_again = await client.post("/channels/web", json={"domain": "pion.kz"})
    assert wa_again.status_code == 201 and wa_again.json()["id"] != wa["id"]
    assert web_again.status_code == 201 and web_again.json()["id"] != web["id"]
    assert web_again.json()["public_key"] != web["public_key"]

    assert (await client.delete(f"/channels/{wa_again.json()['id']}")).status_code == 204
    _, _, other_phone = await create_user(owner_engine, tenant_name="Другой")
    await login(client, sender, other_phone)
    assert (await client.post("/channels/whatsapp", json=wa_payload)).status_code == 201


async def test_disconnect_respects_roles_demo_and_isolation(
    client: AsyncClient,
    owner: uuid.UUID,
    sender: FakeSender,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    own_channel = await make_channel(owner_engine, owner, type_="web", domain="own.kz")
    other_tenant, _, _ = await create_user(owner_engine, tenant_name="Чужой")
    foreign_channel = await make_channel(owner_engine, other_tenant, type_="web", domain="other.kz")

    assert (await client.delete(f"/channels/{foreign_channel}")).status_code == 404

    _, _, manager_phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, manager_phone)
    assert (await client.delete(f"/channels/{own_channel}")).status_code == 403

    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    assert (await client.post("/demo/login")).status_code == 200
    me = (await client.get("/me")).json()
    demo_channel = await make_channel(
        owner_engine, uuid.UUID(me["tenant_id"]), type_="web", domain="demo2.kz"
    )
    demo_resp = await client.delete(f"/channels/{demo_channel}")
    assert demo_resp.status_code == 403
    assert demo_resp.json()["detail"] == "demo_read_only"
