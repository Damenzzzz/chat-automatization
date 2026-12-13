import asyncio
import json
import uuid
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from arq import Retry
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app import worker
from app.agent import nodes as agent_nodes
from app.agent.nodes import PAUSE_REPLY, AgentNodes
from app.agent.respond import FALLBACK
from app.agent.state import ChatState
from app.agent.understand import Understanding
from app.billing.ledger import reply_cost
from app.channels.gateway import FLUSH, Gateway, buffer_key
from app.channels.outbound import Outbound
from app.channels.processor import METER_DELIVERED, Processor, open_conversation
from app.channels.store import load_channel
from app.channels.types import ChannelConfig, Media, OutgoingMessage, ProductCard
from app.channels.web import WebAdapter, customer_id, sign_session, stream_key
from app.core.config import get_settings
from app.db.session import tenant_session
from app.llm.fake import FakeLLM
from app.models import Conversation, LedgerEntry, Message
from tests.agent_helpers import make_agent, make_conversation
from tests.channel_helpers import RecordingAdapter, incoming, make_channel
from tests.conftest import FakeSender, RecordingQueue, create_user, login
from tests.fake_ml import FakeML, make_shop

SMALLTALK = Understanding(lang="ru", intent="smalltalk", complexity="low")
HUMAN = Understanding(lang="ru", intent="human", complexity="low")
REPLY = "Подскажу по наличию и цене."


@dataclass
class ReviewTurn:
    processor: Processor
    adapter: RecordingAdapter
    queue: RecordingQueue
    llm: FakeLLM
    channel: ChannelConfig
    args: tuple[str, str, str, int]

    async def flush(self, attempt: int = 1) -> str:
        return await worker.flush_customer(
            {"processor": self.processor, "job_try": attempt}, *self.args
        )

    async def records(self) -> tuple[list[Message], list[LedgerEntry]]:
        async with tenant_session(UUID(self.args[0])) as session:
            messages = await session.scalars(select(Message).order_by(Message.created_at))
            charges = await session.scalars(select(LedgerEntry).where(LedgerEntry.type == "charge"))
            return list(messages), list(charges)


def _flush_args(queue: RecordingQueue) -> tuple[str, str, str, int]:
    function, args = queue.jobs.pop()
    assert function == FLUSH
    tenant, channel_str, key, seq = args
    assert isinstance(tenant, str) and isinstance(channel_str, str) and isinstance(key, str)
    assert isinstance(seq, int)
    return tenant, channel_str, key, seq


async def build_turn(
    owner_engine: AsyncEngine,
    redis: Any,
    *,
    funds: int = 1_000_000,
    text_body: str = "подскажите по букетам",
    external_id: str = "msg-1",
    media: list[Media] | None = None,
    script: list[Any] | None = None,
    bot_paused: bool = False,
) -> ReviewTurn:
    tenant_id = await make_shop(owner_engine, [], funds=funds)
    if bot_paused:
        async with owner_engine.begin() as conn:
            await conn.execute(
                text("UPDATE tenants SET bot_paused = true WHERE id = :t"), {"t": tenant_id}
            )
    channel_id = await make_channel(owner_engine, tenant_id)
    channel = await load_channel(channel_id)
    assert channel is not None
    llm = FakeLLM(list(script if script is not None else [SMALLTALK, REPLY, SMALLTALK, REPLY]))
    adapter = RecordingAdapter()
    outbound = Outbound({"telegram": adapter})
    ml = FakeML()
    agent, queue = await make_agent(llm, ml=ml, channels=outbound)
    processor = Processor(redis, queue, agent, outbound)
    assert await Gateway(redis, queue).accept(
        channel, incoming(channel_id, external_id, text_body, media=media)
    )
    return ReviewTurn(processor, adapter, queue, llm, channel, _flush_args(queue))


@pytest.mark.parametrize("reason", ["no_balance", "rate_limit"])
async def test_retry_after_zero_balance_gate_loses_pause_reply(
    owner_engine: AsyncEngine, redis: Any, monkeypatch: pytest.MonkeyPatch, reason: str
) -> None:
    funds = 0 if reason == "no_balance" else 1_000_000
    turn = await build_turn(owner_engine, redis, funds=funds, script=[])
    if reason == "rate_limit":

        async def exhausted(self: AgentNodes, *args: Any) -> int:
            return get_settings().bot_replies_per_hour

        monkeypatch.setattr(AgentNodes, "bot_replies_last_hour", exhausted)
    cards = AgentNodes.cards
    failed = False

    async def fail_once(self: AgentNodes, state: ChatState, reply: str) -> list[ProductCard]:
        nonlocal failed
        if not failed:
            failed = True
            raise RuntimeError("временный сбой до reserve_delivery")
        return await cards(self, state, reply)

    monkeypatch.setattr(AgentNodes, "cards", fail_once)
    with pytest.raises(Retry):
        await turn.flush(attempt=1)
    assert turn.adapter.sent == []
    messages, _ = await turn.records()
    async with tenant_session(turn.channel.tenant_id) as session:
        conversation = await session.get(Conversation, messages[0].conversation_id)
        assert conversation is not None and conversation.mode == "human"
        assert conversation.paused_reason == reason

    assert await turn.flush(attempt=2) == "done"
    assert [m.text for _, m in turn.adapter.sent] == [PAUSE_REPLY["ru"]]
    assert await turn.flush(attempt=3) == "empty"
    _, charges = await turn.records()
    assert charges == []


@pytest.mark.parametrize(
    ("script", "reply"),
    [
        ([HUMAN, "Менеджер скоро подключится."], "Менеджер скоро подключится."),
        ([SMALLTALK, "Уточню у менеджера."], "Уточню у менеджера."),
        ([SMALLTALK, "Это стоит 8888 ₸.", "Это стоит 9999 ₸."], FALLBACK["ru"]),
    ],
    ids=["handoff", "promise", "fallback"],
)
async def test_retry_after_handoff_loses_reply_and_llm_usage(
    owner_engine: AsyncEngine,
    redis: Any,
    monkeypatch: pytest.MonkeyPatch,
    script: list[Any],
    reply: str,
) -> None:
    turn = await build_turn(
        owner_engine,
        redis,
        text_body="позовите оператора пожалуйста",
        script=script,
    )
    cards = AgentNodes.cards
    failed = False

    async def fail_once(self: AgentNodes, state: ChatState, reply: str) -> list[ProductCard]:
        nonlocal failed
        if not failed:
            failed = True
            raise RuntimeError("временный сбой до reserve_delivery")
        return await cards(self, state, reply)

    monkeypatch.setattr(AgentNodes, "cards", fail_once)
    with pytest.raises(Retry):
        await turn.flush(attempt=1)
    assert len(turn.llm.calls) == len(script)

    assert await turn.flush(attempt=2) == "done"
    messages, charges = await turn.records()
    assert [m.text for _, m in turn.adapter.sent] == [reply]
    assert [m.role for m in messages] == ["customer", "bot"]
    assert messages[1].tokens_in == 100 * len(script)
    assert len(turn.llm.calls) == len(script)
    assert len(charges) == 1
    assert charges[0].message_id == messages[1].id
    assert await turn.flush(attempt=3) == "empty"


async def test_give_up_with_sending_leaves_bot_mode_and_unnotified(
    owner_engine: AsyncEngine, redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    turn = await build_turn(owner_engine, redis)

    async def crash_mark(self: AgentNodes, state: ChatState) -> None:
        raise RuntimeError("сбой сразу после отправки")

    monkeypatch.setattr(AgentNodes, "mark_answered", crash_mark)
    assert await turn.flush(attempt=worker.FLUSH_MAX_TRIES) == "failed"

    messages, charges = await turn.records()
    assert [message.role for message in messages] == ["customer"]
    assert charges == []
    async with tenant_session(UUID(turn.args[0])) as session:
        conversation = await session.get(Conversation, messages[0].conversation_id)
        assert conversation is not None and conversation.mode == "human"
    assert (messages[0].trace or {}).get("delivery") == "uncertain"
    buffer = buffer_key(turn.channel.id, turn.args[2])
    assert await redis.llen(buffer) == 0
    assert await redis.get(f"batch:{buffer}") is None
    assert await turn.flush() == "empty"
    assert [message.text for _, message in turn.adapter.sent] == [REPLY]
    assert turn.queue.jobs == [
        (
            "notify_manager",
            (
                turn.args[0],
                "turn_failed",
                {"conversation_id": str(messages[0].conversation_id), "channel": "telegram"},
            ),
        ),
    ]


async def test_give_up_strands_second_message_without_flush_job(
    owner_engine: AsyncEngine, redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    second_reply = "Расскажу про доставку заказа."
    turn = await build_turn(owner_engine, redis, script=[SMALLTALK, REPLY, SMALLTALK, second_reply])

    async def broken_cost(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("учёт сломался")

    monkeypatch.setattr(agent_nodes, "reply_cost", broken_cost)
    with pytest.raises(Retry):
        await turn.flush(attempt=1)
    assert len(turn.adapter.sent) == 1

    assert await Gateway(redis, turn.queue).accept(
        turn.channel, incoming(turn.channel.id, "msg-2", "второе сообщение покупателя")
    )
    next_args = _flush_args(turn.queue)
    assert next_args[3] == turn.args[3] + 1

    assert (
        await worker.flush_customer(
            {"processor": turn.processor, "job_try": worker.FLUSH_MAX_TRIES}, *next_args
        )
        == "failed"
    )

    buffer = buffer_key(turn.channel.id, turn.args[2])
    assert await redis.llen(buffer) == 1
    assert await redis.get(f"batch:{buffer}") is None
    assert _flush_args(turn.queue) == next_args
    meter_jobs = [args for name, args in turn.queue.jobs if name == METER_DELIVERED]
    assert len(meter_jobs) == 1 and len(meter_jobs[0]) == 4
    assert all(isinstance(value, str) for value in meter_jobs[0])
    meter_args = tuple(str(value) for value in meter_jobs[0])
    with pytest.raises(Retry):
        await worker.meter_delivered_turn({"processor": turn.processor}, *meter_args)

    monkeypatch.setattr(agent_nodes, "reply_cost", reply_cost)
    assert await worker.flush_customer({"processor": turn.processor}, *next_args) == "done"
    for _ in range(2):
        await worker.meter_delivered_turn({"processor": turn.processor}, *meter_args)

    messages, charges = await turn.records()
    assert [message.content for message in messages] == [
        "подскажите по букетам",
        REPLY,
        "второе сообщение покупателя",
        second_reply,
    ]
    bot_messages = {message.content: message for message in messages if message.role == "bot"}
    assert set(bot_messages) == {REPLY, second_reply}
    assert bot_messages[REPLY].tokens_in == 200
    assert [message.text for _, message in turn.adapter.sent] == [REPLY, second_reply]
    assert len(charges) == 2 and {charge.message_id for charge in charges} == {
        message.id for message in bot_messages.values()
    }


async def test_give_up_persists_input_before_advancing_human_dialogue(
    owner_engine: AsyncEngine, redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    turn = await build_turn(owner_engine, redis, script=[])
    conversation_id = await open_conversation(turn.channel, incoming(turn.channel.id, "msg-1"))
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE conversations SET mode = 'human' WHERE id = :id"),
            {"id": conversation_id},
        )
    run = turn.processor.agent.run

    async def unavailable(**kwargs: Any) -> Any:
        raise RuntimeError("сбой до сохранения входящего сообщения")

    monkeypatch.setattr(turn.processor.agent, "run", unavailable)
    with pytest.raises(Retry):
        await turn.flush()
    assert await Gateway(redis, turn.queue).accept(
        turn.channel, incoming(turn.channel.id, "msg-2", "а самовывоз доступен?")
    )
    next_args = _flush_args(turn.queue)
    assert (
        await worker.flush_customer(
            {"processor": turn.processor, "job_try": worker.FLUSH_MAX_TRIES}, *next_args
        )
        == "failed"
    )
    messages, _ = await turn.records()
    assert [(message.role, message.content) for message in messages] == [
        ("customer", "подскажите по букетам"),
    ]
    assert _flush_args(turn.queue) == next_args
    monkeypatch.setattr(turn.processor.agent, "run", run)
    assert await worker.flush_customer({"processor": turn.processor}, *next_args) == "done"
    messages, charges = await turn.records()
    assert [(message.role, message.content) for message in messages] == [
        ("customer", "подскажите по букетам"),
        ("customer", "а самовывоз доступен?"),
    ]
    assert turn.adapter.sent == [] and charges == []


async def test_give_up_while_bot_paused_replies_and_switches_to_human(
    owner_engine: AsyncEngine, redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    turn = await build_turn(owner_engine, redis, bot_paused=True, script=[])

    async def broken_poke(tenant_id: Any) -> None:
        raise RuntimeError("сбой pubsub")

    monkeypatch.setattr(agent_nodes, "poke", broken_poke)
    assert await turn.flush(attempt=worker.FLUSH_MAX_TRIES) == "failed"

    messages, charges = await turn.records()
    assert [(message.role, message.content) for message in messages] == [
        ("customer", "подскажите по букетам"),
    ]
    async with tenant_session(UUID(turn.args[0])) as session:
        conversation = await session.get(Conversation, messages[0].conversation_id)
        assert conversation is not None and conversation.mode == "bot"
    assert turn.adapter.sent == [] and charges == [] and turn.queue.jobs == []
    assert await turn.flush() == "empty"


@pytest.mark.parametrize("stop", ["disabled", "suspended"])
async def test_give_up_respects_channel_and_shop_status(
    owner_engine: AsyncEngine, redis: Any, monkeypatch: pytest.MonkeyPatch, stop: str
) -> None:
    turn = await build_turn(owner_engine, redis, script=[])

    async def deactivate(**kwargs: Any) -> Any:
        async with owner_engine.begin() as conn:
            if stop == "disabled":
                await conn.execute(
                    text("UPDATE channels SET status = 'disabled' WHERE id = :id"),
                    {"id": turn.channel.id},
                )
            else:
                await conn.execute(
                    text("UPDATE tenants SET status = 'suspended' WHERE id = :id"),
                    {"id": turn.channel.tenant_id},
                )
        raise RuntimeError("сбой до сохранения входящего сообщения")

    monkeypatch.setattr(turn.processor.agent, "run", deactivate)

    assert await turn.flush(attempt=worker.FLUSH_MAX_TRIES) == "failed"
    messages, charges = await turn.records()
    assert [(message.role, message.content) for message in messages] == [
        ("customer", "подскажите по букетам"),
    ]
    async with tenant_session(turn.channel.tenant_id) as session:
        conversation = await session.get(Conversation, messages[0].conversation_id)
        assert conversation is not None and conversation.mode == "bot"
    assert turn.adapter.sent == [] and charges == [] and turn.queue.jobs == []
    assert await turn.flush() == "empty"


async def test_give_up_rechecks_pause_after_reserving_delivery(
    owner_engine: AsyncEngine, redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    turn = await build_turn(owner_engine, redis, script=[])
    send_give_up = turn.processor.send_give_up

    async def broken_poke(tenant_id: Any) -> None:
        raise RuntimeError("сбой pubsub")

    async def pause_before_send(*args: Any) -> bool:
        async with owner_engine.begin() as conn:
            await conn.execute(
                text("UPDATE tenants SET bot_paused = true WHERE id = :id"),
                {"id": turn.channel.tenant_id},
            )
        return await send_give_up(*args)

    monkeypatch.setattr(agent_nodes, "poke", broken_poke)
    monkeypatch.setattr(turn.processor, "send_give_up", pause_before_send)

    assert await turn.flush(attempt=worker.FLUSH_MAX_TRIES) == "failed"
    messages, charges = await turn.records()
    assert [message.role for message in messages] == ["customer"]
    async with tenant_session(turn.channel.tenant_id) as session:
        conversation = await session.get(Conversation, messages[0].conversation_id)
        assert conversation is not None and conversation.mode == "bot"
    assert turn.adapter.sent == [] and charges == [] and turn.queue.jobs == []
    assert await turn.flush() == "empty"


async def test_cancel_mid_turn_releases_lock_and_does_not_leak_pg_connections(
    owner_engine: AsyncEngine, redis: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    turn = await build_turn(owner_engine, redis)
    entered = asyncio.Event()
    blocker = asyncio.Event()
    run = turn.processor.agent.run

    async def stall(**kwargs: Any) -> Any:
        entered.set()
        await blocker.wait()
        return await run(**kwargs)

    monkeypatch.setattr(turn.processor.agent, "run", stall)

    async def app_connections() -> int:
        async with owner_engine.connect() as conn:
            count = await conn.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity"
                    " WHERE datname = current_database() AND usename = 'satushy_app_test'"
                )
            )
        return int(count or 0)

    baseline = await app_connections()
    for _ in range(3):
        entered.clear()
        task = asyncio.create_task(turn.flush())
        await entered.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    assert await app_connections() <= baseline + 1

    monkeypatch.setattr(turn.processor.agent, "run", run)
    assert await turn.flush() == "done"
    assert [m.text for _, m in turn.adapter.sent] == [REPLY]


async def test_new_message_works_after_takeover_and_release(
    owner_engine: AsyncEngine,
    redis: Any,
    client: AsyncClient,
    sender: FakeSender,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    turn = await build_turn(owner_engine, redis, script=[SMALLTALK, REPLY, SMALLTALK, REPLY])
    tenant_id = UUID(turn.args[0])
    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=tenant_id)
    assert (await login(client, sender, phone)).status_code == 200

    entered = asyncio.Event()
    finish = asyncio.Event()
    generate = turn.llm.generate

    async def paused(*args: Any, **kwargs: Any) -> Any:
        if kwargs.get("response_schema") is None and not entered.is_set():
            entered.set()
            await finish.wait()
        return await generate(*args, **kwargs)

    monkeypatch.setattr(turn.llm, "generate", paused)
    async with asyncio.timeout(5), asyncio.TaskGroup() as tasks:
        first_task = tasks.create_task(turn.flush())
        await entered.wait()
        messages, _ = await turn.records()
        conversation_id = messages[0].conversation_id
        assert (await client.post(f"/conversations/{conversation_id}/takeover")).status_code == 200
        assert (await client.post(f"/conversations/{conversation_id}/release")).status_code == 200
        finish.set()
        assert await first_task == "done"

    assert turn.adapter.sent == []
    assert await Gateway(redis, turn.queue).accept(
        turn.channel, incoming(turn.channel.id, "msg-2", "а доставка сколько стоит?")
    )
    second_args = _flush_args(turn.queue)
    assert await worker.flush_customer({"processor": turn.processor}, *second_args) == "done"

    messages, charges = await turn.records()
    assert [m.role for m in messages] == ["customer", "customer", "bot"]
    assert [m.text for _, m in turn.adapter.sent] == [REPLY]
    assert len(charges) == 1


async def test_widget_and_voice_turns_work_with_delivery_tracking(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    tenant_id = await make_shop(owner_engine, [])
    web_id = await make_channel(
        owner_engine,
        tenant_id,
        type_="web",
        secret=None,
        public_key=uuid.uuid4().hex,
        domain="pion.kz",
    )
    web_channel = await load_channel(web_id)
    assert web_channel is not None
    session_token = sign_session("session-token-0123456789abcd")
    parsed = WebAdapter().parse(
        web_channel, {"session": session_token, "id": "w1", "text": "как дела"}
    )
    assert len(parsed) == 1

    llm = FakeLLM([SMALLTALK, REPLY, SMALLTALK, "Голосовое поняли."])
    outbound = Outbound({"web": WebAdapter(), "telegram": RecordingAdapter()})
    agent, queue = await make_agent(llm, ml=FakeML(), channels=outbound)
    processor = Processor(redis, queue, agent, outbound)
    gateway = Gateway(redis, queue)

    assert await gateway.accept(web_channel, parsed[0])
    web_args = _flush_args(queue)
    assert await worker.flush_customer({"processor": processor}, *web_args) == "done"

    events = await redis.xrange(stream_key(web_id, customer_id(session_token)))
    assert len(events) == 1
    assert json.loads(events[0][1]["data"])["text"] == REPLY

    tg_id = await make_channel(owner_engine, tenant_id, type_="telegram")
    tg_channel = await load_channel(tg_id)
    assert tg_channel is not None
    voice_msg = incoming(
        tg_id,
        "v-1",
        "",
        media=[Media(file_id="audio-1", mime_type="audio/ogg", size=128)],
    )
    assert await gateway.accept(tg_channel, voice_msg)
    tg_args = _flush_args(queue)
    assert await worker.flush_customer({"processor": processor}, *tg_args) == "done"

    async with tenant_session(tenant_id) as session:
        charges = list(
            await session.scalars(select(LedgerEntry).where(LedgerEntry.type == "charge"))
        )
        customer_msgs = list(
            await session.scalars(
                select(Message).where(Message.role == "customer").order_by(Message.created_at)
            )
        )
    assert len(charges) == 2
    assert all((m.trace or {}) == {"delivery": "done", "answered": True} for m in customer_msgs)


async def test_sandbox_and_zero_balance_happy_path_work_with_delivery_tracking(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    tenant_id, sandbox_conv = await make_conversation(owner_engine, funds=0)
    agent, _ = await make_agent(FakeLLM([SMALLTALK, REPLY]))
    sandbox_turn = await agent.run(
        tenant_id=tenant_id,
        conversation_id=sandbox_conv,
        text="какие цветы есть?",
        sandbox=True,
    )
    assert sandbox_turn.reply == REPLY

    channel_id = await make_channel(owner_engine, tenant_id)
    channel = await load_channel(channel_id)
    assert channel is not None
    adapter = RecordingAdapter()
    outbound = Outbound({"telegram": adapter})
    chan_agent, queue = await make_agent(FakeLLM([]), channels=outbound)
    processor = Processor(redis, queue, chan_agent, outbound)
    assert await Gateway(redis, queue).accept(
        channel, incoming(channel_id, "z1", "сколько стоят розы?")
    )
    args = _flush_args(queue)
    assert await worker.flush_customer({"processor": processor}, *args) == "done"
    assert [m.text for _, m in adapter.sent] == [PAUSE_REPLY["ru"]]
    async with tenant_session(tenant_id) as session:
        msg = await session.scalar(
            select(Message).where(Message.role == "customer", Message.external_id == "z1")
        )
        assert msg is not None and msg.trace == {"delivery": "done", "answered": True}


async def test_takeover_waits_for_inflight_channel_send_without_deadlock(
    owner_engine: AsyncEngine,
    redis: Any,
    client: AsyncClient,
    sender: FakeSender,
) -> None:
    entered = asyncio.Event()
    release_send = asyncio.Event()

    class BlockingAdapter(RecordingAdapter):
        async def send(
            self, channel: ChannelConfig, customer_external_id: str, message: OutgoingMessage
        ) -> None:
            entered.set()
            await release_send.wait()
            await super().send(channel, customer_external_id, message)

    tenant_id = await make_shop(owner_engine, [])
    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=tenant_id)
    assert (await login(client, sender, phone)).status_code == 200
    channel_id = await make_channel(owner_engine, tenant_id)
    channel = await load_channel(channel_id)
    assert channel is not None
    adapter = BlockingAdapter()
    outbound = Outbound({"telegram": adapter})
    agent, queue = await make_agent(FakeLLM([SMALLTALK, REPLY]), channels=outbound)
    processor = Processor(redis, queue, agent, outbound)
    assert await Gateway(redis, queue).accept(
        channel, incoming(channel_id, "m-lock", "подскажите по заказу")
    )
    args = _flush_args(queue)

    async with asyncio.timeout(5), asyncio.TaskGroup() as tasks:
        turn_task = tasks.create_task(worker.flush_customer({"processor": processor}, *args))
        await entered.wait()
        async with tenant_session(tenant_id) as session:
            conversation_id = await session.scalar(select(Conversation.id))
        assert conversation_id is not None
        takeover_task = tasks.create_task(client.post(f"/conversations/{conversation_id}/takeover"))
        await asyncio.sleep(0.05)
        assert not takeover_task.done()
        release_send.set()
        assert await turn_task == "done"
        response = await takeover_task
        assert response.status_code == 200
        assert response.json()["mode"] == "human"

    assert [m.text for _, m in adapter.sent] == [REPLY]
