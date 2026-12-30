import asyncio
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from arq import Retry
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from app import worker
from app.agent.nodes import AgentNodes
from app.agent.runtime import TurnResult
from app.agent.state import ChatState
from app.agent.understand import Understanding
from app.channels.gateway import FLUSH, Gateway
from app.channels.outbound import Outbound
from app.channels.processor import Processor
from app.channels.store import load_channel
from app.channels.types import ChannelConfig, ProductCard
from app.core.config import get_settings
from app.db.session import tenant_session
from app.llm import LLMResponse
from app.llm.fake import FakeLLM
from app.models import Conversation, LedgerEntry, Message
from tests.agent_helpers import make_agent
from tests.channel_helpers import RecordingAdapter, incoming, make_channel
from tests.conftest import FakeSender, RecordingQueue, create_user, login
from tests.fake_ml import make_shop

SMALLTALK = Understanding(lang="ru", intent="smalltalk", complexity="low")
REPLY = "Здравствуйте!"


@dataclass
class BufferedTurn:
    processor: Processor
    adapter: RecordingAdapter
    queue: RecordingQueue
    llm: FakeLLM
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


@pytest.fixture
async def buffered_turn(owner_engine: AsyncEngine, redis: Redis) -> BufferedTurn:
    tenant_id = await make_shop(owner_engine, [])
    channel_id = await make_channel(owner_engine, tenant_id)
    channel = await load_channel(channel_id)
    assert channel is not None
    llm = FakeLLM([SMALLTALK, REPLY, SMALLTALK, REPLY])
    adapter = RecordingAdapter()
    outbound = Outbound({"telegram": adapter})
    agent, queue = await make_agent(llm, channels=outbound)
    processor = Processor(redis, queue, agent, outbound)
    assert await Gateway(redis, queue).accept(
        channel, incoming(channel_id, "message-1", "как дела")
    )
    function, args = queue.jobs.pop()
    assert function == FLUSH
    tenant, channel_str, key, seq = args
    assert isinstance(tenant, str) and isinstance(channel_str, str) and isinstance(key, str)
    assert isinstance(seq, int)
    return BufferedTurn(processor, adapter, queue, llm, (tenant, channel_str, key, seq))


async def test_flush_retry_before_send(
    buffered_turn: BufferedTurn, monkeypatch: pytest.MonkeyPatch
) -> None:
    cards = AgentNodes.cards
    failed = False

    async def fail_once(self: AgentNodes, state: ChatState, reply: str) -> list[ProductCard]:
        nonlocal failed
        if not failed:
            failed = True
            raise RuntimeError("воркер упал до отправки")
        return await cards(self, state, reply)

    monkeypatch.setattr(AgentNodes, "cards", fail_once)
    with pytest.raises(Retry):
        await buffered_turn.flush()
    assert not buffered_turn.adapter.sent
    assert await buffered_turn.flush(attempt=2) == "done"

    messages, charges = await buffered_turn.records()
    assert [message.role for message in messages] == ["customer", "bot"]
    assert [message.text for _, message in buffered_turn.adapter.sent] == [REPLY]
    assert len(charges) == 1
    assert charges[0].message_id == messages[1].id


async def test_sweep_retries_a_turn_already_answered_and_charged(
    buffered_turn: BufferedTurn, monkeypatch: pytest.MonkeyPatch
) -> None:
    trim = buffered_turn.processor.finish_batch

    async def fail_trim(channel: ChannelConfig, key: str, size: int) -> None:
        raise RuntimeError("воркер упал до очистки буфера")

    monkeypatch.setattr(buffered_turn.processor, "finish_batch", fail_trim)
    with pytest.raises(Retry):
        await buffered_turn.flush()
    assert len(buffered_turn.adapter.sent) == 1
    monkeypatch.setattr(buffered_turn.processor, "finish_batch", trim)
    monkeypatch.setattr(worker, "get_queue", lambda: buffered_turn.queue)

    assert await worker.sweep_inbox({}, stale_seconds=0) == 1
    assert buffered_turn.queue.jobs[-1] == (FLUSH, buffered_turn.args)
    assert await buffered_turn.flush() == "done"
    assert await buffered_turn.flush() == "empty"

    messages, charges = await buffered_turn.records()
    assert [message.role for message in messages] == ["customer", "bot"]
    assert [message.text for _, message in buffered_turn.adapter.sent] == [REPLY]
    assert len(charges) == 1
    assert len(buffered_turn.llm.calls) == 2


@pytest.mark.parametrize(
    "confirmed", [False, True], ids=["before-confirmation", "after-confirmation"]
)
async def test_flush_retry_after_delivery(
    buffered_turn: BufferedTurn, monkeypatch: pytest.MonkeyPatch, confirmed: bool
) -> None:
    mark = AgentNodes.mark_answered

    async def crash(self: AgentNodes, state: ChatState) -> None:
        if len(buffered_turn.adapter.sent) == 1:
            if confirmed:
                await mark(self, state)
            raise RuntimeError("воркер упал после отправки")
        await mark(self, state)

    monkeypatch.setattr(AgentNodes, "mark_answered", crash)
    with pytest.raises(Retry):
        await buffered_turn.flush()
    assert [message.text for _, message in buffered_turn.adapter.sent] == [REPLY]
    assert await buffered_turn.flush(attempt=2) == "done"

    messages, charges = await buffered_turn.records()
    assert [message.text for _, message in buffered_turn.adapter.sent] == [REPLY]
    assert len(buffered_turn.llm.calls) == 2
    if confirmed:
        assert [message.role for message in messages] == ["customer", "bot"]
        assert messages[1].content == REPLY
        assert messages[1].tokens_in == 200
        assert len(charges) == 1
        assert charges[0].message_id == messages[1].id
        assert any(step.get("delivered") for step in (messages[1].trace or {})["steps"])
    else:
        assert [message.role for message in messages] == ["customer"]
        assert not charges
        async with tenant_session(UUID(buffered_turn.args[0])) as session:
            conversation = await session.get(Conversation, messages[0].conversation_id)
            assert conversation is not None and conversation.mode == "human"
        assert any(
            job
            == (
                "notify_manager",
                (
                    buffered_turn.args[0],
                    "customer_message",
                    {"conversation_id": str(messages[0].conversation_id), "channel": "telegram"},
                ),
            )
            for job in buffered_turn.queue.jobs
        )


async def test_last_retry_does_not_send_fallback_for_delivered_reply(
    buffered_turn: BufferedTurn, monkeypatch: pytest.MonkeyPatch
) -> None:
    mark = AgentNodes.mark_answered

    async def crash(self: AgentNodes, state: ChatState) -> None:
        await mark(self, state)
        raise RuntimeError("воркер упал после отметки о доставке")

    monkeypatch.setattr(AgentNodes, "mark_answered", crash)
    with pytest.raises(Retry):
        await buffered_turn.flush()
    confirmed_reply = buffered_turn.processor.agent

    async def unavailable(**kwargs: Any) -> Any:
        raise RuntimeError("учёт недоступен")

    with monkeypatch.context() as patch:
        patch.setattr(confirmed_reply, "run", unavailable)
        assert await buffered_turn.flush(attempt=worker.FLUSH_MAX_TRIES) == "failed"
    assert [message.text for _, message in buffered_turn.adapter.sent] == [REPLY]
    assert await buffered_turn.flush() == "done"
    messages, charges = await buffered_turn.records()
    assert [message.role for message in messages] == ["customer", "bot"]
    assert len(charges) == 1


async def test_recovery_keeps_new_arrivals_out_of_the_delivered_batch(
    buffered_turn: BufferedTurn, redis: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    mark = AgentNodes.mark_answered

    async def crash(self: AgentNodes, state: ChatState) -> None:
        await mark(self, state)
        raise RuntimeError("воркер упал после отметки о доставке")

    with monkeypatch.context() as patch:
        patch.setattr(AgentNodes, "mark_answered", crash)
        with pytest.raises(Retry):
            await buffered_turn.flush()

    tenant, channel_id, key, seq = buffered_turn.args
    channel = await load_channel(UUID(channel_id))
    assert channel is not None
    assert await Gateway(redis, buffered_turn.queue).accept(
        channel, incoming(channel.id, "message-2", "что нового")
    )
    next_turn = (tenant, channel_id, key, seq + 1)
    assert await worker.flush_customer({"processor": buffered_turn.processor}, *next_turn) == "done"
    messages, charges = await buffered_turn.records()
    assert [(message.role, message.content) for message in messages] == [
        ("customer", "как дела"),
        ("bot", REPLY),
    ]
    assert len(charges) == 1
    assert buffered_turn.queue.jobs[-1] == (FLUSH, next_turn)
    debounce = get_settings().channel_debounce_seconds
    assert buffered_turn.queue.delays[-1] == debounce

    assert await worker.flush_customer({"processor": buffered_turn.processor}, *next_turn) == "done"
    messages, charges = await buffered_turn.records()
    assert [message.content for message in messages] == ["как дела", REPLY, "что нового", REPLY]
    assert len(charges) == 2


async def test_lost_redis_lease_does_not_start_a_second_turn(
    buffered_turn: BufferedTurn, redis: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    entered = asyncio.Event()
    finish = asyncio.Event()
    run = buffered_turn.processor.agent.run
    lock_key = ""

    async def paused(**kwargs: Any) -> TurnResult:
        nonlocal lock_key
        if not entered.is_set():
            lock_key = f"lock:conversation:{kwargs['conversation_id']}"
            entered.set()
            await finish.wait()
        return await run(**kwargs)

    monkeypatch.setattr(buffered_turn.processor.agent, "run", paused)
    second = Processor(
        redis, buffered_turn.queue, buffered_turn.processor.agent, buffered_turn.processor.outbound
    )
    async with asyncio.timeout(30), asyncio.TaskGroup() as tasks:
        first = tasks.create_task(buffered_turn.flush())
        await entered.wait()
        assert await redis.pexpire(lock_key, 0)
        assert await second.flush(*buffered_turn.args) == "busy"
        assert buffered_turn.queue.jobs[-1] == (FLUSH, buffered_turn.args)
        replacement = redis.lock(lock_key, timeout=30)
        assert await replacement.acquire()
        token = await redis.get(lock_key)
        finish.set()
        assert await first == "done"
        assert await redis.get(lock_key) == token
        await replacement.release()

    assert await second.flush(*buffered_turn.args) == "empty"
    messages, charges = await buffered_turn.records()
    assert [message.role for message in messages] == ["customer", "bot"]
    assert [message.text for _, message in buffered_turn.adapter.sent] == [REPLY]
    assert len(charges) == 1
    assert len(buffered_turn.llm.calls) == 2


@pytest.mark.parametrize(
    ("reply", "fail_send", "release"),
    [
        (REPLY, False, False),
        ("Уточню у менеджера.", False, False),
        (REPLY, True, False),
        (REPLY, False, True),
    ],
    ids=["reply", "bot-handoff", "last-retry", "manager-release"],
)
async def test_manager_takeover_stops_an_inflight_bot_reply(
    buffered_turn: BufferedTurn,
    client: AsyncClient,
    sender: FakeSender,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    reply: str,
    fail_send: bool,
    release: bool,
) -> None:
    tenant_id = UUID(buffered_turn.args[0])
    _, manager, phone = await create_user(owner_engine, role="manager", tenant_id=tenant_id)
    assert (await login(client, sender, phone)).status_code == 200
    buffered_turn.llm.script[:] = [SMALLTALK, reply]
    entered = asyncio.Event()
    finish = asyncio.Event()
    generate = buffered_turn.llm.generate

    async def paused(*args: Any, **kwargs: Any) -> LLMResponse:
        if kwargs.get("response_schema") is None:
            entered.set()
            await finish.wait()
        return await generate(*args, **kwargs)

    async def fail_before_send(self: AgentNodes, state: ChatState, reply: str) -> list[ProductCard]:
        raise RuntimeError("воркер упал до отправки")

    monkeypatch.setattr(buffered_turn.llm, "generate", paused)
    if fail_send:
        monkeypatch.setattr(AgentNodes, "cards", fail_before_send)
    async with asyncio.timeout(30), asyncio.TaskGroup() as tasks:
        attempt = worker.FLUSH_MAX_TRIES if fail_send else 1
        turn = tasks.create_task(buffered_turn.flush(attempt=attempt))
        await entered.wait()
        messages, _ = await buffered_turn.records()
        assert len(messages) == 1
        conversation_id = messages[0].conversation_id
        takeover = await client.post(f"/conversations/{conversation_id}/takeover")
        assert takeover.status_code == 200
        assert takeover.json()["mode"] == "human"
        assert takeover.json()["assignee_id"] == str(manager)
        if release:
            assert (
                await client.post(f"/conversations/{conversation_id}/release")
            ).status_code == 200
        finish.set()
        assert await turn == ("failed" if fail_send else "done")

    messages, charges = await buffered_turn.records()
    assert [message.role for message in messages] == ["customer"]
    assert buffered_turn.adapter.sent == []
    assert charges == []
