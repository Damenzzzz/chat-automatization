import asyncio
import uuid
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.agent import nodes
from app.billing.ledger import Charge, charge_reply, get_balance
from app.db.session import tenant_session
from app.llm.fake import FakeLLM
from app.models import LedgerEntry
from tests.agent_helpers import make_agent, make_conversation
from tests.test_agent_repeat import Sent
from tests.test_turn_retry import REPLY, SMALLTALK


async def test_concurrent_replies_never_overdraw_the_shop(
    owner_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    tenant_id, first = await make_conversation(owner_engine, funds=1)
    _, second = await make_conversation(owner_engine, tenant_id)
    channel = Sent()
    left, _ = await make_agent(FakeLLM([SMALLTALK, REPLY]), channels=channel)
    right, _ = await make_agent(FakeLLM([SMALLTALK, REPLY]), channels=channel)
    barrier = asyncio.Barrier(2)
    sessions: set[AsyncSession] = set()

    async def concurrent_charge(
        session: AsyncSession,
        tenant_id: uuid.UUID,
        message_id: uuid.UUID,
        usage: list[dict[str, Any]],
        model: str | None,
        cost: Decimal,
    ) -> Charge:
        sessions.add(session)
        await barrier.wait()
        return await charge_reply(session, tenant_id, message_id, usage, model, cost)

    monkeypatch.setattr(nodes, "charge_reply", concurrent_charge)
    async with asyncio.timeout(5):
        turns = await asyncio.gather(
            left.run(
                tenant_id=tenant_id,
                conversation_id=first,
                text="как дела",
                channel_id=uuid.uuid4(),
                customer_external_id="first",
                external_id="first",
            ),
            right.run(
                tenant_id=tenant_id,
                conversation_id=second,
                text="как дела",
                channel_id=uuid.uuid4(),
                customer_external_id="second",
                external_id="second",
            ),
        )

    assert len(sessions) == 2
    assert channel.texts == [REPLY, REPLY]
    assert sorted(turn.trace[-1]["charge"]["charged_kzt"] for turn in turns) == [0, 1]
    async with tenant_session(tenant_id) as session:
        amounts = await session.scalars(
            select(LedgerEntry.amount_kzt).where(LedgerEntry.type == "charge")
        )
        assert list(amounts) == [-1]
        assert await get_balance(session) == 0
