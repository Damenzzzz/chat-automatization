import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Literal

import structlog
from redis.exceptions import RedisError
from sqlalchemy import func, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.pool import NullPool

from app.agent.runtime import Agent
from app.agent.tools import NOTIFY
from app.channels.gateway import DEDUP_TTL, FLUSH, buffer_key, seq_key
from app.channels.outbound import Outbound
from app.channels.store import load_channel
from app.channels.types import ChannelConfig, ChannelError, IncomingMessage, OutgoingMessage
from app.core.config import get_settings
from app.core.poke import poke
from app.core.queue import Queue
from app.db.session import make_engine, tenant_session
from app.marketing.optout import handle_campaign_opt_out
from app.models import Channel, Conversation, Customer, Message, Tenant
from app.photos import attach_photos

log = structlog.get_logger()

LOCK_TTL = 120
BUSY_DELAY = 1.0
METER_DELIVERED = "meter_delivered_turn"
GIVE_UP_REPLY = (
    "Не получилось ответить сразу, передали ваш вопрос менеджеру."
    " Жауап бере алмадық, сұрағыңызды менеджерге жібердік."
)
Outcome = Literal["superseded", "empty", "skipped", "busy", "done"]


@dataclass(frozen=True)
class MergedMessage:
    text: str
    media: list[dict[str, Any]]
    external_id: str
    customer_external_id: str
    size: int
    page: dict[str, str] | None


def merge_messages(batch: list[IncomingMessage]) -> MergedMessage:
    return MergedMessage(
        text="\n".join(m.text for m in batch if m.text),
        media=[item.model_dump() for m in batch for item in m.media],
        external_id=batch[-1].external_id,
        customer_external_id=batch[-1].customer_external_id,
        size=len(batch),
        page=next((m.page for m in reversed(batch) if m.page), None),
    )


async def open_conversation(channel: ChannelConfig, message: IncomingMessage) -> uuid.UUID:
    async with tenant_session(channel.tenant_id) as session:
        stmt = insert(Customer).values(
            tenant_id=channel.tenant_id,
            channel=channel.type,
            external_id=message.customer_external_id,
            name=message.customer_name,
        )
        await session.execute(
            stmt.on_conflict_do_nothing(
                index_elements=[Customer.tenant_id, Customer.channel, Customer.external_id]
            )
        )
        customer_id = await session.scalar(
            select(Customer.id).where(
                Customer.channel == channel.type,
                Customer.external_id == message.customer_external_id,
            )
        )
        if message.customer_name:
            await session.execute(
                update(Customer)
                .where(
                    Customer.id == customer_id,
                    Customer.name.is_distinct_from(message.customer_name),
                )
                .values(name=message.customer_name)
            )
        await session.execute(
            insert(Conversation)
            .values(tenant_id=channel.tenant_id, customer_id=customer_id, channel_id=channel.id)
            .on_conflict_do_nothing(
                index_elements=[
                    Conversation.tenant_id,
                    Conversation.customer_id,
                    Conversation.channel_id,
                ],
                index_where=text("status = 'open' AND NOT sandbox"),
            )
        )
        conversation_id = await session.scalar(
            select(Conversation.id).where(
                Conversation.customer_id == customer_id,
                Conversation.channel_id == channel.id,
                Conversation.status == "open",
                Conversation.sandbox.is_(False),
            )
        )
    assert conversation_id is not None  # noqa: S101
    return conversation_id


async def keep_locked(lock: Any) -> None:
    while True:
        await asyncio.sleep(LOCK_TTL / 3)
        try:
            await lock.extend(LOCK_TTL, replace_ttl=True)
        except RedisError:
            log.warning("channel.lock_renewal_failed")
            return


@lru_cache
def conversation_lock_engine() -> AsyncEngine:
    return make_engine(get_settings().database_url, poolclass=NullPool)


async def suspended(tenant_id: uuid.UUID) -> bool:
    async with tenant_session(tenant_id) as session:
        status = await session.scalar(select(Tenant.status).where(Tenant.id == tenant_id))
    return status == "suspended"


async def emergency_reply_allowed(session: AsyncSession, channel_id: uuid.UUID) -> bool:
    allowed = await session.scalar(
        select(Channel.id)
        .join(Tenant, Tenant.id == Channel.tenant_id)
        .where(
            Channel.id == channel_id,
            Channel.status != "disabled",
            Channel.paused.is_(False),
            Tenant.status != "suspended",
            Tenant.bot_paused.is_(False),
        )
    )
    return allowed is not None


class Processor:
    def __init__(self, redis: Any, queue: Queue, agent: Agent, outbound: Outbound) -> None:
        self.redis = redis
        self.queue = queue
        self.agent = agent
        self.outbound = outbound

    @asynccontextmanager
    async def conversation_lock(self, conversation_id: uuid.UUID) -> AsyncIterator[bool]:
        lock = self.redis.lock(
            f"lock:conversation:{conversation_id}", timeout=LOCK_TTL, blocking=False
        )
        if not await lock.acquire():
            yield False
            return
        watchdog = asyncio.create_task(keep_locked(lock))
        try:
            async with conversation_lock_engine().begin() as connection:
                acquired = await connection.scalar(
                    text("SELECT pg_try_advisory_xact_lock(hashtextextended(:key, 0))"),
                    {"key": f"conversation:{conversation_id}"},
                )
                yield bool(acquired)
        finally:
            watchdog.cancel()
            with suppress(asyncio.CancelledError):
                await watchdog
            try:
                await lock.release()
            except RedisError:
                log.warning("channel.lock_lost", conversation_id=str(conversation_id))

    async def flush(self, tenant_id: str, channel_id: str, key: str, seq: int) -> Outcome:
        if int(await self.redis.get(seq_key(channel_id, key)) or 0) != seq:
            return "superseded"
        buffer = buffer_key(channel_id, key)
        batch_key = f"batch:{buffer}"
        head = await self.redis.lindex(buffer, 0)
        if head is None:
            return "empty"
        channel = await load_channel(uuid.UUID(channel_id))
        if channel is None or channel.status == "disabled" or await suspended(channel.tenant_id):
            await self.redis.delete(buffer, batch_key)
            return "skipped"
        conversation_id = await open_conversation(
            channel, IncomingMessage.model_validate_json(head)
        )
        async with self.conversation_lock(conversation_id) as acquired:
            if not acquired:
                await self.queue.enqueue(
                    FLUSH, tenant_id, channel_id, key, seq, defer_by=BUSY_DELAY
                )
                return "busy"
            if int(await self.redis.get(seq_key(channel_id, key)) or 0) != seq:
                return "superseded"
            raw = await self.read_batch(buffer, batch_key)
            if not raw:
                return "empty"
            batch = [IncomingMessage.model_validate_json(item) for item in raw]
            for message in batch:
                await self.outbound.acknowledge(channel.id, message)
            merged = merge_messages(batch)
            if not merged.media and await handle_campaign_opt_out(
                channel,
                conversation_id,
                merged.text,
                merged.external_id,
                merged.customer_external_id,
                self.outbound,
            ):
                await self.finish_batch(channel, key, len(raw))
                log.info(
                    "campaign.opt_out",
                    channel_id=channel_id,
                    conversation_id=str(conversation_id),
                )
                return "done"
            turn = await self.agent.run(
                tenant_id=channel.tenant_id,
                conversation_id=conversation_id,
                text=merged.text,
                channel=channel.type,
                channel_id=channel.id,
                customer_external_id=merged.customer_external_id,
                external_id=merged.external_id,
                media=merged.media,
                page=merged.page,
            )
            await self.finish_batch(channel, key, len(raw))
            if turn.human_mode and turn.reply is None:
                await self.notify(channel, conversation_id, "customer_message")
            log.info(
                "channel.turn",
                channel_id=channel_id,
                conversation_id=str(conversation_id),
                merged=merged.size,
                human_mode=turn.human_mode,
            )
            return "done"

    async def read_batch(self, buffer: str, batch_key: str) -> list[str]:
        size = int(await self.redis.get(batch_key) or 0)
        raw: list[str] = await self.redis.lrange(buffer, 0, size - 1)
        if not size and raw:
            await self.redis.set(batch_key, len(raw), ex=DEDUP_TTL)
        return raw

    async def finish_batch(self, channel: ChannelConfig, key: str, size: int) -> None:
        buffer = buffer_key(channel.id, key)
        pipe = self.redis.pipeline(transaction=True)
        pipe.ltrim(buffer, size, -1)
        pipe.delete(f"batch:{buffer}")
        pipe.llen(buffer)
        pipe.get(seq_key(channel.id, key))
        _, _, remaining, seq = await pipe.execute()
        if remaining and seq:
            await self.queue.enqueue(
                FLUSH,
                str(channel.tenant_id),
                str(channel.id),
                key,
                int(seq),
                defer_by=get_settings().channel_debounce_seconds,
            )

    async def notify(self, channel: ChannelConfig, conversation_id: uuid.UUID, event: str) -> None:
        await self.queue.enqueue(
            NOTIFY,
            str(channel.tenant_id),
            event,
            {"conversation_id": str(conversation_id), "channel": channel.type},
        )

    async def give_up(self, channel_id: str, key: str) -> None:
        buffer = buffer_key(channel_id, key)
        head = await self.redis.lindex(buffer, 0)
        channel = await load_channel(uuid.UUID(channel_id))
        if head is None or channel is None:
            return
        conversation_id = await open_conversation(
            channel, IncomingMessage.model_validate_json(head)
        )
        async with self.conversation_lock(conversation_id) as acquired:
            if acquired:
                await self.fail_batch(channel, conversation_id, key)

    async def fail_batch(
        self, channel: ChannelConfig, conversation_id: uuid.UUID, key: str
    ) -> None:
        buffer = buffer_key(channel.id, key)
        raw = await self.read_batch(buffer, f"batch:{buffer}")
        if not raw:
            return
        merged = merge_messages([IncomingMessage.model_validate_json(item) for item in raw])
        async with tenant_session(channel.tenant_id) as session:
            conversation = await session.scalar(
                select(Conversation)
                .where(Conversation.id == conversation_id)
                .with_for_update(key_share=True)
            )
            if conversation is None:
                return
            incoming = await session.scalar(
                select(Message).where(
                    Message.conversation_id == conversation_id,
                    Message.role == "customer",
                    Message.external_id == merged.external_id,
                )
            )
            if incoming is None:
                incoming = Message(
                    tenant_id=channel.tenant_id,
                    conversation_id=conversation_id,
                    role="customer",
                    external_id=merged.external_id,
                    content=merged.text or None,
                    media={"items": merged.media} if merged.media else None,
                )
                session.add(incoming)
                await attach_photos(session, conversation_id, merged.media)
                conversation.last_message_at = func.now()
                await session.flush()
            stored = incoming.trace or {}
            delivery = stored.get("delivery")
            pending = not (delivery or stored.get("answered") or stored.get("manager_takeover"))
            pending = pending and await emergency_reply_allowed(session, channel.id)
            emergency = pending and conversation.mode == "bot"
            waiting_for_manager = pending and conversation.mode == "human"
            if delivery == "sending":
                incoming.trace = {**stored, "delivery": "uncertain"}
                conversation.mode = "human"
            elif emergency:
                incoming.trace = {**stored, "delivery": "sending"}
        if delivery == "sending":
            await self.notify(channel, conversation_id, "turn_failed")
            await poke(channel.tenant_id)
        elif delivery == "sent":
            if await self.redis.llen(buffer) <= merged.size:
                return
            checkpoint_id = await self.agent.meter_checkpoint(conversation_id, incoming.id)
            await self.queue.enqueue(
                METER_DELIVERED,
                str(channel.tenant_id),
                str(conversation_id),
                str(incoming.id),
                checkpoint_id,
                job_id=f"meter-delivered:{incoming.id}",
            )
        if emergency and await self.send_give_up(channel, conversation_id, incoming.id, merged):
            await self.notify(channel, conversation_id, "turn_failed")
        elif waiting_for_manager:
            await self.notify(channel, conversation_id, "customer_message")
        await self.finish_batch(channel, key, merged.size)

    async def send_give_up(
        self,
        channel: ChannelConfig,
        conversation_id: uuid.UUID,
        message_id: uuid.UUID,
        merged: MergedMessage,
    ) -> bool:
        async with tenant_session(channel.tenant_id) as session:
            conversation = await session.scalar(
                select(Conversation)
                .where(Conversation.id == conversation_id)
                .with_for_update(key_share=True)
            )
            incoming = await session.get(Message, message_id)
            if incoming is None or conversation is None:
                return False
            stored = incoming.trace or {}
            if (
                conversation.mode != "bot"
                or stored.get("manager_takeover")
                or not await emergency_reply_allowed(session, channel.id)
            ):
                incoming.trace = {**stored, "delivery": "done"}
                return False
            delivered = True
            try:
                await self.outbound.send(
                    channel.id, merged.customer_external_id, OutgoingMessage(text=GIVE_UP_REPLY)
                )
            except ChannelError as exc:
                delivered = False
                log.warning(
                    "channel.give_up_send_failed", channel_id=str(channel.id), error=str(exc)
                )
            session.add(
                Message(
                    tenant_id=channel.tenant_id,
                    conversation_id=conversation_id,
                    role="bot",
                    content=GIVE_UP_REPLY,
                    trace={
                        "steps": [{"node": "send", "delivered": delivered, "failed_turn": True}]
                    },
                )
            )
            conversation.mode = "human"
            conversation.last_message_at = func.now()
            incoming.trace = {"delivery": "done", "answered": delivered}
        return True
