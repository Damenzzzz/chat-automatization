import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.understand import Understanding
from app.channels.gateway import FLUSH, Gateway
from app.channels.outbound import Outbound
from app.channels.processor import Processor
from app.channels.store import load_channel
from app.llm.fake import FakeLLM
from app.marketing.optout import OPT_OUT_REPLY_KK, OPT_OUT_REPLY_RU, is_opt_out_command
from tests.agent_helpers import make_agent
from tests.channel_helpers import RecordingAdapter, incoming, make_channel
from tests.conftest import RecordingQueue
from tests.fake_ml import make_shop


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("стоп", True),
        ("  СТОП!!! ", True),
        ("Stop.", True),
        ("Тоқта?", True),
        ("«Отписаться»", True),
        ("стоп, а сколько стоит доставка", False),
        ("не стоп", False),
        ("", False),
        ("привет", False),
    ],
)
def test_is_opt_out_command(raw: str, expected: bool) -> None:
    assert is_opt_out_command(raw) is expected


async def _seed_sent_campaign(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    channel_id: uuid.UUID,
    customer_external_id: str,
    *,
    lang: str = "ru",
    sent: bool = True,
    status: str = "sent",
    reason: str | None = None,
) -> tuple[uuid.UUID, uuid.UUID]:
    async with engine.begin() as conn:
        customer_id = await conn.scalar(
            text(
                "INSERT INTO customers (tenant_id, channel, external_id, lang)"
                " VALUES (:t, 'telegram', :ext, :lang) RETURNING id"
            ),
            {"t": tenant_id, "ext": customer_external_id, "lang": lang},
        )
        conv_id = await conn.scalar(
            text(
                "INSERT INTO conversations (tenant_id, customer_id, channel_id)"
                " VALUES (:t, :c, :ch) RETURNING id"
            ),
            {"t": tenant_id, "c": customer_id, "ch": channel_id},
        )
        if sent:
            campaign_id = await conn.scalar(
                text(
                    "INSERT INTO campaigns (tenant_id, name, body, status)"
                    " VALUES (:t, 'Весна', 'Новые пионы', 'done') RETURNING id"
                ),
                {"t": tenant_id},
            )
            await conn.execute(
                text(
                    "INSERT INTO campaign_recipients"
                    " (tenant_id, campaign_id, customer_id, conversation_id,"
                    "  channel_id, channel, status, reason, sent_at)"
                    " VALUES (:t, :cmp, :c, :conv, :ch, 'telegram', :status, :reason, :at)"
                ),
                {
                    "t": tenant_id,
                    "cmp": campaign_id,
                    "c": customer_id,
                    "conv": conv_id,
                    "ch": channel_id,
                    "status": status,
                    "reason": reason,
                    "at": datetime.now(UTC),
                },
            )
    assert isinstance(customer_id, uuid.UUID) and isinstance(conv_id, uuid.UUID)
    return customer_id, conv_id


async def _run_incoming(
    redis: Any,
    channel_id: uuid.UUID,
    text_body: str,
    customer_ext: str,
    *,
    llm: FakeLLM,
) -> tuple[str, RecordingAdapter]:
    queue = RecordingQueue()
    channel = await load_channel(channel_id)
    assert channel is not None
    gateway = Gateway(redis, queue)
    await gateway.accept(
        channel, incoming(channel_id, f"ext-{uuid.uuid4()}", text_body, customer=customer_ext)
    )
    adapter = RecordingAdapter()
    outbound = Outbound({"telegram": adapter})
    agent, agent_queue = await make_agent(llm=llm, channels=outbound)
    processor = Processor(redis, agent_queue, agent, outbound)
    name, args = queue.jobs[-1]
    assert name == FLUSH
    outcome = await processor.flush(str(args[0]), str(args[1]), str(args[2]), int(str(args[3])))
    return outcome, adapter


async def test_stop_from_campaign_recipient_opts_out_without_llm(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    tenant_id = await make_shop(owner_engine, [])
    channel_id = await make_channel(owner_engine, tenant_id)
    customer_id, _ = await _seed_sent_campaign(owner_engine, tenant_id, channel_id, "tg-1")

    llm = FakeLLM([])
    outcome, adapter = await _run_incoming(redis, channel_id, "СТОП!", "tg-1", llm=llm)

    assert outcome == "done"
    assert llm.calls == []
    assert len(adapter.sent) == 1
    assert adapter.sent[0][1].text == OPT_OUT_REPLY_RU

    async with owner_engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT marketing_opt_out, marketing_opt_out_at FROM customers WHERE id = :id"
                ),
                {"id": customer_id},
            )
        ).one()
    assert row.marketing_opt_out is True
    assert row.marketing_opt_out_at is not None


@pytest.mark.parametrize(
    ("status", "reason", "opted_out"),
    [("failed", "uncertain", True), ("sending", None, True), ("failed", "send_failed", False)],
)
async def test_stop_counts_when_message_may_have_arrived(
    owner_engine: AsyncEngine, redis: Any, status: str, reason: str | None, opted_out: bool
) -> None:
    tenant_id = await make_shop(owner_engine, [])
    channel_id = await make_channel(owner_engine, tenant_id)
    customer_id, _ = await _seed_sent_campaign(
        owner_engine, tenant_id, channel_id, "tg-maybe", status=status, reason=reason
    )

    llm = FakeLLM([Understanding(lang="ru", intent="smalltalk", complexity="low"), "Чем помочь?"])
    outcome, _ = await _run_incoming(redis, channel_id, "стоп", "tg-maybe", llm=llm)

    assert outcome == "done"
    assert (llm.calls == []) is opted_out
    async with owner_engine.connect() as conn:
        assert (
            await conn.scalar(
                text("SELECT marketing_opt_out FROM customers WHERE id = :id"), {"id": customer_id}
            )
            is opted_out
        )


async def test_kazakh_stop_replies_in_kazakh(owner_engine: AsyncEngine, redis: Any) -> None:
    tenant_id = await make_shop(owner_engine, [])
    channel_id = await make_channel(owner_engine, tenant_id)
    customer_id, _ = await _seed_sent_campaign(
        owner_engine, tenant_id, channel_id, "tg-kk", lang="kk"
    )

    llm = FakeLLM([])
    outcome, adapter = await _run_incoming(redis, channel_id, "Тоқта!", "tg-kk", llm=llm)

    assert outcome == "done"
    assert llm.calls == []
    assert adapter.sent[0][1].text == OPT_OUT_REPLY_KK

    async with owner_engine.connect() as conn:
        opt_out = await conn.scalar(
            text("SELECT marketing_opt_out FROM customers WHERE id = :id"), {"id": customer_id}
        )
    assert opt_out is True


async def test_stop_from_customer_without_campaign_goes_to_bot(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    tenant_id = await make_shop(owner_engine, [])
    channel_id = await make_channel(owner_engine, tenant_id)
    customer_id, _ = await _seed_sent_campaign(
        owner_engine, tenant_id, channel_id, "tg-never", sent=False
    )

    llm = FakeLLM([Understanding(lang="ru", intent="smalltalk", complexity="low"), "Чем помочь?"])
    outcome, adapter = await _run_incoming(redis, channel_id, "стоп", "tg-never", llm=llm)

    assert outcome == "done"
    assert len(llm.calls) >= 1
    assert adapter.sent[0][1].text == "Чем помочь?"

    async with owner_engine.connect() as conn:
        opt_out = await conn.scalar(
            text("SELECT marketing_opt_out FROM customers WHERE id = :id"), {"id": customer_id}
        )
    assert opt_out is False


async def test_customer_card_shows_and_updates_opt_out(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await make_channel(owner_engine, owner)
    customer_id, conv_id = await _seed_sent_campaign(
        owner_engine, owner, channel_id, "tg-card", sent=False
    )

    detail = (await client.get(f"/customers/{customer_id}")).json()
    assert detail["marketing_opt_out"] is False
    assert detail["marketing_opt_out_at"] is None

    turned_on = (
        await client.patch(f"/customers/{customer_id}", json={"marketing_opt_out": True})
    ).json()
    assert turned_on["marketing_opt_out"] is True
    assert turned_on["marketing_opt_out_at"] is not None

    conv = (await client.get(f"/conversations/{conv_id}")).json()
    assert conv["customer"]["marketing_opt_out"] is True

    turned_off = (
        await client.patch(f"/conversations/{conv_id}/customer", json={"marketing_opt_out": False})
    ).json()
    assert turned_off["marketing_opt_out"] is False
    assert turned_off["marketing_opt_out_at"] is None
