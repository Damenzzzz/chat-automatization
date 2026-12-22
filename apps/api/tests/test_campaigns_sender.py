import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.channels.outbound import Outbound
from app.channels.types import ChannelConfig, OutgoingMessage
from app.marketing.sender import (
    SEND_CAMPAIGN,
    SenderDeps,
    is_quiet_hours,
    next_allowed_time,
    process_campaign,
    resume_stalled_campaigns,
)
from app.marketing.text import OPT_OUT_FOOTER_RU
from app.worker import WorkerSettings
from tests.channel_helpers import RecordingAdapter, make_channel
from tests.conftest import RecordingQueue, create_user


class SlowAdapter(RecordingAdapter):
    def __init__(self, delay: float = 0.05) -> None:
        super().__init__()
        self.delay = delay

    async def send(
        self, channel: ChannelConfig, customer_external_id: str, message: OutgoingMessage
    ) -> None:
        await asyncio.sleep(self.delay)
        await super().send(channel, customer_external_id, message)


class ExplodingAdapter(RecordingAdapter):
    async def send(
        self, channel: ChannelConfig, customer_external_id: str, message: OutgoingMessage
    ) -> None:
        self.sent.append((customer_external_id, message))
        raise TimeoutError("connection reset after send")


async def _setup_campaign(
    engine: AsyncEngine,
    *,
    recipients: int = 3,
    channel_type: str = "telegram",
    status: str = "sending",
    timezone_name: str | None = "Asia/Almaty",
    msg_age: timedelta = timedelta(hours=1),
    now: datetime,
) -> tuple[uuid.UUID, uuid.UUID, list[uuid.UUID]]:
    tenant_id, _, _ = await create_user(engine)
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE tenants SET timezone = :tz WHERE id = :t"),
            {"tz": timezone_name, "t": tenant_id},
        )
    channel_id = await make_channel(engine, tenant_id, type_=channel_type)
    customer_ids: list[uuid.UUID] = []
    async with engine.begin() as conn:
        campaign_id = await conn.scalar(
            text(
                "INSERT INTO campaigns (tenant_id, name, body, lang, status)"
                " VALUES (:t, 'Весна', 'Привет, {имя}! Новые букеты.', 'ru', :st) RETURNING id"
            ),
            {"t": tenant_id, "st": status},
        )
        for i in range(recipients):
            cid = await conn.scalar(
                text(
                    "INSERT INTO customers (tenant_id, channel, external_id, name)"
                    " VALUES (:t, :ch, :ext, :name) RETURNING id"
                ),
                {"t": tenant_id, "ch": channel_type, "ext": f"user-{i}", "name": f"Клиент {i}"},
            )
            conv_id = await conn.scalar(
                text(
                    "INSERT INTO conversations"
                    " (tenant_id, customer_id, channel_id, last_message_at)"
                    " VALUES (:t, :c, :ch, :at) RETURNING id"
                ),
                {"t": tenant_id, "c": cid, "ch": channel_id, "at": now - msg_age},
            )
            await conn.execute(
                text(
                    "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                    " VALUES (:t, :conv, 'customer', 'привет', :at)"
                ),
                {"t": tenant_id, "conv": conv_id, "at": now - msg_age},
            )
            await conn.execute(
                text(
                    "INSERT INTO campaign_recipients"
                    " (tenant_id, campaign_id, customer_id, conversation_id,"
                    "  channel_id, channel, status)"
                    " VALUES (:t, :cmp, :c, :conv, :ch, :type, 'pending')"
                ),
                {
                    "t": tenant_id,
                    "cmp": campaign_id,
                    "c": cid,
                    "conv": conv_id,
                    "ch": channel_id,
                    "type": channel_type,
                },
            )
            assert isinstance(cid, uuid.UUID)
            customer_ids.append(cid)
    assert isinstance(campaign_id, uuid.UUID)
    return tenant_id, campaign_id, customer_ids


def test_quiet_hours_respects_shop_timezone() -> None:
    # 16:30 UTC = 21:30 Asia/Almaty (UTC+5) -> quiet hours
    night_almaty = datetime(2026, 12, 22, 16, 30, tzinfo=UTC)
    assert is_quiet_hours(night_almaty, "Asia/Almaty") is True
    wake = next_allowed_time(night_almaty, "Asia/Almaty")
    assert wake == datetime(2026, 12, 23, 4, 0, tzinfo=UTC)

    # 05:00 UTC = 10:00 Asia/Almaty -> allowed
    day_almaty = datetime(2026, 12, 22, 5, 0, tzinfo=UTC)
    assert is_quiet_hours(day_almaty, "Asia/Almaty") is False


def test_worker_registers_send_campaign() -> None:
    names = {getattr(fn, "name", getattr(fn, "__name__", "")) for fn in WorkerSettings.functions}
    assert SEND_CAMPAIGN in names


async def test_quiet_hours_defers_campaign_to_morning(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    night = datetime(2026, 12, 22, 17, 0, tzinfo=UTC)  # 22:00 Almaty
    tenant_id, campaign_id, _ = await _setup_campaign(owner_engine, recipients=2, now=night)
    adapter = RecordingAdapter()
    queue = RecordingQueue()
    deps = SenderDeps(
        redis=redis,
        outbound=Outbound({"telegram": adapter}),
        queue=queue,
        delay_seconds=0,
        now=lambda: night,
    )

    result = await process_campaign(tenant_id, campaign_id, deps)

    assert result == "deferred_quiet_hours"
    assert adapter.sent == []
    assert queue.jobs == [(SEND_CAMPAIGN, (str(tenant_id), str(campaign_id)))]
    assert queue.delays[0] is not None and queue.delays[0] > 0

    async with owner_engine.connect() as conn:
        row = (
            await conn.execute(
                text("SELECT status, scheduled_at FROM campaigns WHERE id = :id"),
                {"id": campaign_id},
            )
        ).one()
    assert row.status == "scheduled"
    assert row.scheduled_at == datetime(2026, 12, 23, 4, 0, tzinfo=UTC)


async def test_send_records_dialog_message_and_retry_never_duplicates(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    day = datetime(2026, 12, 22, 7, 0, tzinfo=UTC)  # 12:00 Almaty
    tenant_id, campaign_id, _ = await _setup_campaign(owner_engine, recipients=2, now=day)
    adapter = RecordingAdapter()
    remembered: list[tuple[uuid.UUID, str]] = []

    async def remember(conv_id: uuid.UUID, body: str) -> None:
        remembered.append((conv_id, body))

    deps = SenderDeps(
        redis=redis,
        outbound=Outbound({"telegram": adapter}),
        queue=RecordingQueue(),
        remember=remember,
        delay_seconds=0,
        now=lambda: day,
    )

    assert await process_campaign(tenant_id, campaign_id, deps) == "done"
    assert await process_campaign(tenant_id, campaign_id, deps) == "stopped"
    assert len(adapter.sent) == 2
    assert len(remembered) == 2
    assert OPT_OUT_FOOTER_RU in adapter.sent[0][1].text

    async with owner_engine.connect() as conn:
        msg_count = await conn.scalar(
            text("SELECT count(*) FROM messages WHERE tenant_id = :t AND role = 'bot'"),
            {"t": tenant_id},
        )
        status = await conn.scalar(
            text("SELECT status FROM campaigns WHERE id = :id"), {"id": campaign_id}
        )
    assert msg_count == 2
    assert status == "done"


async def test_parallel_workers_never_double_send(owner_engine: AsyncEngine, redis: Any) -> None:
    day = datetime(2026, 12, 22, 7, 0, tzinfo=UTC)
    tenant_id, campaign_id, _ = await _setup_campaign(owner_engine, recipients=6, now=day)
    adapter = SlowAdapter(delay=0.03)
    deps = SenderDeps(
        redis=redis,
        outbound=Outbound({"telegram": adapter}),
        queue=RecordingQueue(),
        delay_seconds=0,
        now=lambda: day,
    )

    await asyncio.gather(
        process_campaign(tenant_id, campaign_id, deps),
        process_campaign(tenant_id, campaign_id, deps),
    )

    sent_targets = [target for target, _ in adapter.sent]
    assert len(sent_targets) == 6
    assert len(set(sent_targets)) == 6


async def test_uncertain_outcome_and_crashed_sending_are_not_retried(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    day = datetime(2026, 12, 22, 7, 0, tzinfo=UTC)
    tenant_id, campaign_id, customer_ids = await _setup_campaign(
        owner_engine, recipients=2, now=day
    )
    # Имитируем падение воркера: первый получатель остался в статусе sending без lease в Redis.
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE campaign_recipients SET status = 'sending'"
                " WHERE campaign_id = :cmp AND customer_id = :c"
            ),
            {"cmp": campaign_id, "c": customer_ids[0]},
        )

    exploding = ExplodingAdapter()
    deps = SenderDeps(
        redis=redis,
        outbound=Outbound({"telegram": exploding}),
        queue=RecordingQueue(),
        delay_seconds=0,
        now=lambda: day,
    )

    assert await process_campaign(tenant_id, campaign_id, deps) == "done"
    # Первому (упавшему) не отправляли, второму отправили один раз и получили таймаут.
    assert [target for target, _ in exploding.sent] == ["user-1"]

    # Повторный запуск тоже никому не отправляет.
    assert await process_campaign(tenant_id, campaign_id, deps) == "stopped"
    assert len(exploding.sent) == 1

    async with owner_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT customer_id, status, reason FROM campaign_recipients"
                    " WHERE campaign_id = :cmp"
                ),
                {"cmp": campaign_id},
            )
        ).all()
    by_customer = {row.customer_id: (row.status, row.reason) for row in rows}
    assert by_customer[customer_ids[0]] == ("failed", "uncertain")
    assert by_customer[customer_ids[1]] == ("failed", "uncertain")


async def test_cancel_stops_remaining_recipients(owner_engine: AsyncEngine, redis: Any) -> None:
    day = datetime(2026, 12, 22, 7, 0, tzinfo=UTC)
    tenant_id, campaign_id, _ = await _setup_campaign(
        owner_engine,
        recipients=3,
        channel_type="telegram",
        msg_age=timedelta(hours=1),
        now=day,
    )

    class CancellingAdapter(RecordingAdapter):
        async def send(
            self, channel: ChannelConfig, customer_external_id: str, message: OutgoingMessage
        ) -> None:
            await super().send(channel, customer_external_id, message)
            async with owner_engine.begin() as conn:
                await conn.execute(
                    text("UPDATE campaigns SET status = 'cancelled' WHERE id = :id"),
                    {"id": campaign_id},
                )

    adapter = CancellingAdapter()
    deps = SenderDeps(
        redis=redis,
        outbound=Outbound({"telegram": adapter}),
        queue=RecordingQueue(),
        delay_seconds=0,
        now=lambda: day,
    )

    result = await process_campaign(tenant_id, campaign_id, deps)
    assert result == "cancelled"
    assert len(adapter.sent) == 1

    async with owner_engine.connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT status, reason FROM campaign_recipients WHERE campaign_id = :cmp"),
                {"cmp": campaign_id},
            )
        ).all()
    statuses = [(row.status, row.reason) for row in rows]
    assert statuses.count(("sent", None)) == 1
    assert statuses.count(("skipped", "cancelled")) == 2


async def test_send_rechecks_window_and_opt_out_live(owner_engine: AsyncEngine, redis: Any) -> None:
    day = datetime(2026, 12, 22, 7, 0, tzinfo=UTC)
    tenant_id, campaign_id, customer_ids = await _setup_campaign(
        owner_engine,
        recipients=2,
        channel_type="whatsapp",
        msg_age=timedelta(hours=1),
        now=day,
    )
    # После постановки в очередь: у первого вышло окно 23ч, второй отказался.
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE messages SET created_at = :old"
                " WHERE conversation_id IN"
                " (SELECT id FROM conversations WHERE customer_id = :c)"
            ),
            {"old": day - timedelta(hours=24), "c": customer_ids[0]},
        )
        await conn.execute(
            text("UPDATE customers SET marketing_opt_out = true WHERE id = :c"),
            {"c": customer_ids[1]},
        )

    adapter = RecordingAdapter()
    adapter.type = "whatsapp"
    deps = SenderDeps(
        redis=redis,
        outbound=Outbound({"whatsapp": adapter}),
        queue=RecordingQueue(),
        delay_seconds=0,
        now=lambda: day,
    )

    assert await process_campaign(tenant_id, campaign_id, deps) == "done"
    assert adapter.sent == []

    async with owner_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT customer_id, status, reason FROM campaign_recipients"
                    " WHERE campaign_id = :cmp"
                ),
                {"cmp": campaign_id},
            )
        ).all()
    by_customer = {row.customer_id: (row.status, row.reason) for row in rows}
    assert by_customer[customer_ids[0]] == ("skipped", "window_24h")
    assert by_customer[customer_ids[1]] == ("skipped", "opt_out")


async def _age(
    engine: AsyncEngine, campaign_id: uuid.UUID, *, campaign: timedelta, recipients: timedelta
) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE campaigns SET updated_at = now() - CAST(:age AS interval) WHERE id = :id"),
            {"age": campaign, "id": campaign_id},
        )
        await conn.execute(
            text(
                "UPDATE campaign_recipients SET updated_at = now() - CAST(:age AS interval)"
                " WHERE campaign_id = :id"
            ),
            {"age": recipients, "id": campaign_id},
        )


async def test_lost_job_is_resumed_only_for_stalled_campaigns(owner_engine: AsyncEngine) -> None:
    now = datetime.now(UTC)
    old, fresh = timedelta(minutes=30), timedelta(minutes=1)

    first_tenant, lost, _ = await _setup_campaign(owner_engine, recipients=1, now=now)
    await _age(owner_engine, lost, campaign=old, recipients=old)

    second_tenant, overdue, _ = await _setup_campaign(
        owner_engine, recipients=1, status="scheduled", now=now
    )
    await _age(owner_engine, overdue, campaign=old, recipients=old)

    _, working, _ = await _setup_campaign(owner_engine, recipients=1, now=now)
    await _age(owner_engine, working, campaign=old, recipients=fresh)

    _, future, _ = await _setup_campaign(owner_engine, recipients=1, status="scheduled", now=now)
    await _age(owner_engine, future, campaign=old, recipients=old)

    _, finished, _ = await _setup_campaign(owner_engine, recipients=1, status="done", now=now)
    await _age(owner_engine, finished, campaign=old, recipients=old)

    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE campaigns SET scheduled_at = :at WHERE id = :id"),
            [
                {"at": now - timedelta(minutes=30), "id": overdue},
                {"at": now + timedelta(hours=3), "id": future},
            ],
        )

    queue = RecordingQueue()
    assert await resume_stalled_campaigns(queue) == 2
    assert sorted(queue.jobs) == sorted(
        [
            (SEND_CAMPAIGN, (str(first_tenant), str(lost))),
            (SEND_CAMPAIGN, (str(second_tenant), str(overdue))),
        ]
    )


def test_worker_resumes_stalled_campaigns_on_schedule() -> None:
    assert "cron:resume_campaigns" in {job.name for job in WorkerSettings.cron_jobs}
