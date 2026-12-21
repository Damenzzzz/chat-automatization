import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.understand import Understanding
from app.channels.gateway import Gateway
from app.channels.outbound import Outbound
from app.channels.processor import Processor
from app.channels.store import load_channel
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
