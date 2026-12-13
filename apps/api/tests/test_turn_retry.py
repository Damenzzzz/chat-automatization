from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from arq import Retry
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from app import worker
from app.agent.nodes import AgentNodes
from app.agent.state import ChatState
from app.agent.understand import Understanding
from app.channels.gateway import FLUSH, Gateway
from app.channels.outbound import Outbound
from app.channels.processor import Processor
from app.channels.store import load_channel
from app.channels.types import ProductCard
from app.db.session import tenant_session
from app.llm.fake import FakeLLM
from app.models import LedgerEntry, Message
from tests.agent_helpers import make_agent
from tests.channel_helpers import RecordingAdapter, incoming, make_channel
from tests.conftest import RecordingQueue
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
    assert await Gateway(redis, queue).accept(channel, incoming(channel_id, "message-1"))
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
    buffered_turn: BufferedTurn, redis: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    trim = redis.ltrim

    def fail_trim(name: str, start: int, end: int) -> Any:
        raise RuntimeError("воркер упал до очистки буфера")

    monkeypatch.setattr(redis, "ltrim", fail_trim)
    with pytest.raises(Retry):
        await buffered_turn.flush()
    assert len(buffered_turn.adapter.sent) == 1
    monkeypatch.setattr(redis, "ltrim", trim)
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
