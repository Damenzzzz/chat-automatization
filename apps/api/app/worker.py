import uuid
from typing import Any, ClassVar

import httpx
import structlog
from arq import Retry, cron, func
from arq.connections import RedisSettings

from app.agent.checkpoint import close_checkpointer, get_checkpointer
from app.agent.nodes import AgentDeps
from app.agent.runtime import Agent
from app.assemble.service import ASSEMBLE
from app.assemble.service import run as run_assemble
from app.automations.base import Deps
from app.automations.runner import purge_runs, run_due
from app.automations.self_check import SELF_CHECK, self_check
from app.billing.alerts import NOTIFY_OWNER, send_owner_message
from app.catalog.ingest import run_ingest
from app.catalog.reindex import reindex_tenant, tenants_needing_reindex
from app.catalog.sync import SYNC_SHEET, due_syncs, sync_sheet
from app.chains.engine import process_tenant, purge_events
from app.chains.engine import run_due as run_due_chains
from app.chains.events import PROCESS_CHAINS
from app.channels.gateway import FLUSH, seq_key
from app.channels.idle import (
    purge_search_log,
    release_idle_conversations,
    retire_idle_conversations,
)
from app.channels.outbound import Outbound
from app.channels.processor import METER_DELIVERED, Processor
from app.channels.registry import get_adapters
from app.channels.staff import notify_staff
from app.channels.store import load_channel
from app.channels.telegram import TelegramAdapter
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.core.monitoring import init_monitoring
from app.core.queue import REINDEX, ArqQueue, enqueue_reindex, get_queue
from app.core.redis import get_redis
from app.core.storage import get_storage
from app.integrations.delivery import DELIVER_WEBHOOK, MAX_ATTEMPTS, deliver_lead_webhook
from app.llm import get_llm
from app.marketing.sender import (
    SEND_CAMPAIGN,
    SenderDeps,
    process_campaign,
    resume_stalled_campaigns,
)
from app.mlclient import get_ml_client
from app.photos import purge_photos
from app.posts.publisher import PUBLISH_POST, PublishDeps, handle_due_posts, process_post

_settings = get_settings()
configure_logging(_settings.log_level, json=_settings.env == "prod")
init_monitoring(_settings, "worker")
log = structlog.get_logger()

FLUSH_MAX_TRIES = 3
STALE_BUFFER_SECONDS = 90
EVENTS_KEEP_DAYS = 90


async def ping(ctx: dict[str, Any]) -> str:
    return "pong"


async def ingest_catalog(ctx: dict[str, Any], tenant_id: str, job_id: str) -> dict[str, int]:
    stats = await run_ingest(uuid.UUID(tenant_id), uuid.UUID(job_id), get_storage())
    if stats.created or stats.updated:
        await enqueue_reindex(ArqQueue(_settings.redis_url, pool=ctx["redis"]), tenant_id)
    return vars(stats)


async def refresh_sheet(
    ctx: dict[str, Any], tenant_id: str, source_id: str, force: bool = False
) -> str:
    async def notify(tenant: uuid.UUID, message: str) -> object:
        return await send_owner_message(tenant, message, get_adapters())

    async with httpx.AsyncClient(timeout=30.0) as http:
        result = await sync_sheet(
            uuid.UUID(tenant_id), uuid.UUID(source_id), http, get_storage(), notify, force=force
        )
    if result == "done":
        await enqueue_reindex(ArqQueue(_settings.redis_url, pool=ctx["redis"]), tenant_id)
    return result


async def refresh_sheets(ctx: dict[str, Any]) -> int:
    queue = ArqQueue(_settings.redis_url, pool=ctx["redis"])
    due = await due_syncs()
    for tenant_id, source_id in due:
        await queue.enqueue(SYNC_SHEET, str(tenant_id), str(source_id), job_id=f"sheet:{source_id}")
    return len(due)


async def reindex_embeddings(ctx: dict[str, Any], tenant_id: str) -> dict[str, int]:
    stats = await reindex_tenant(uuid.UUID(tenant_id), get_ml_client())
    return vars(stats)


async def reindex_all(ctx: dict[str, Any]) -> int:
    tenants = await tenants_needing_reindex()
    queue = ArqQueue(_settings.redis_url, pool=ctx["redis"])
    for tenant_id in tenants:
        await enqueue_reindex(queue, tenant_id)
    return len(tenants)


async def notify_manager(
    ctx: dict[str, Any], tenant_id: str, event: str, payload: dict[str, Any]
) -> None:
    sent = await notify_staff(get_redis(), uuid.UUID(tenant_id), event, payload, get_adapters())
    log.info("manager.notify", tenant_id=tenant_id, notification=event, sent=sent, **payload)


async def release_idle(ctx: dict[str, Any]) -> int:
    hours = _settings.human_idle_release_hours
    if hours <= 0:
        return 0
    released = await release_idle_conversations(hours)
    if released:
        log.info("conversations.released", count=released)
    return released


async def notify_owner(ctx: dict[str, Any], tenant_id: str, text: str) -> int:
    return await send_owner_message(uuid.UUID(tenant_id), text, get_adapters())


async def flush_customer(
    ctx: dict[str, Any], tenant_id: str, channel_id: str, key: str, seq: int
) -> str:
    processor: Processor = ctx["processor"]
    try:
        return await processor.flush(tenant_id, channel_id, key, seq)
    except Exception as exc:
        attempt = ctx.get("job_try", 1)
        log.exception("channel.flush_failed", channel_id=channel_id, attempt=attempt)
        if attempt < FLUSH_MAX_TRIES:
            raise Retry(defer=attempt * 5) from exc
        await processor.give_up(channel_id, key)
        return "failed"


async def meter_delivered_turn(
    ctx: dict[str, Any], tenant_id: str, conversation_id: str, message_id: str, checkpoint_id: str
) -> None:
    processor: Processor = ctx["processor"]
    conversation = uuid.UUID(conversation_id)
    delay = 5 * ctx.get("job_try", 1)
    async with processor.conversation_lock(conversation) as acquired:
        if not acquired:
            raise Retry(defer=delay)
        try:
            await processor.agent.meter_delivered(
                uuid.UUID(tenant_id), conversation, uuid.UUID(message_id), checkpoint_id
            )
        except Exception as exc:
            log.exception("channel.meter_delivered_failed", conversation_id=conversation_id)
            raise Retry(defer=delay) from exc


async def startup(ctx: dict[str, Any]) -> None:
    queue = get_queue()
    outbound = Outbound(get_adapters())
    deps = AgentDeps(
        llm=get_llm(),
        ml=get_ml_client(),
        queue=queue,
        channels=outbound,
        storage=get_storage(),
    )
    agent = Agent(deps, await get_checkpointer())
    ctx["agent"] = agent
    ctx["processor"] = Processor(get_redis(), queue, agent, outbound)


async def shutdown(ctx: dict[str, Any]) -> None:
    await close_checkpointer()


async def housekeeping(ctx: dict[str, Any]) -> dict[str, int]:
    retired = await retire_idle_conversations(
        _settings.conversation_idle_close_days, _settings.sandbox_keep_days
    )
    checkpointer = await get_checkpointer()
    for conversation_id in retired:
        await checkpointer.adelete_thread(str(conversation_id))
    purged = await purge_search_log(_settings.search_log_keep_days)
    runs = await purge_runs(_settings.search_log_keep_days)
    events = await purge_events(EVENTS_KEEP_DAYS)
    photos = await purge_photos(get_storage(), _settings.photo_keep_days)
    log.info(
        "housekeeping.done",
        retired=len(retired),
        search_log=purged,
        automation_runs=runs,
        shop_events=events,
        photos=photos,
    )
    return {
        "retired": len(retired),
        "search_log": purged,
        "automation_runs": runs,
        "shop_events": events,
        "photos": photos,
    }


async def run_automations(ctx: dict[str, Any]) -> int:
    agent: Agent = ctx["agent"]
    deps = Deps(get_redis(), get_adapters(), Outbound(get_adapters()), agent.remember_manager_reply)
    return await run_due(deps)


def automation_deps(ctx: dict[str, Any]) -> Deps:
    agent: Agent = ctx["agent"]
    return Deps(get_redis(), get_adapters(), Outbound(get_adapters()), agent.remember_manager_reply)


async def process_chains(ctx: dict[str, Any], tenant_id: str) -> int:
    return await process_tenant(uuid.UUID(tenant_id), automation_deps(ctx))


async def run_chains(ctx: dict[str, Any]) -> int:
    return await run_due_chains(automation_deps(ctx))


async def send_campaign(ctx: dict[str, Any], tenant_id: str, campaign_id: str) -> str:
    agent: Agent = ctx["agent"]
    deps = SenderDeps(
        redis=get_redis(),
        outbound=Outbound(get_adapters()),
        queue=ArqQueue(_settings.redis_url, pool=ctx.get("redis")),
        remember=agent.remember_manager_reply,
    )
    return await process_campaign(uuid.UUID(tenant_id), uuid.UUID(campaign_id), deps)


async def sweep_inbox(ctx: dict[str, Any], stale_seconds: int = STALE_BUFFER_SECONDS) -> int:
    redis, queue, swept = get_redis(), get_queue(), 0
    async for name in redis.scan_iter(match="inbox:*", count=200):
        idle = await redis.object("IDLETIME", name)
        if idle is None or idle < stale_seconds:
            continue
        _, channel_id, key = name.split(":", 2)
        channel = await load_channel(uuid.UUID(channel_id))
        if channel is None:
            await redis.delete(name)
            continue
        seq = int(await redis.get(seq_key(channel_id, key)) or 0)
        await queue.enqueue(FLUSH, str(channel.tenant_id), channel_id, key, seq)
        swept += 1
    if swept:
        log.warning("channel.inbox_swept", count=swept)
    return swept


async def assemble_site(ctx: dict[str, Any], tenant_id: str) -> str:
    state = await run_assemble(uuid.UUID(tenant_id), get_redis(), get_llm())
    return state.status if state else "skipped"


async def self_check_bot(ctx: dict[str, Any], tenant_id: str) -> str:
    return await self_check(
        uuid.UUID(tenant_id), ctx["agent"], get_llm(), get_redis(), get_adapters()
    )


async def publish_post(ctx: dict[str, Any], tenant_id: str, post_id: str) -> str:
    deps = PublishDeps(poster=TelegramAdapter(), storage=get_storage())
    return await process_post(uuid.UUID(tenant_id), uuid.UUID(post_id), deps)


async def due_posts(ctx: dict[str, Any]) -> int:
    return await handle_due_posts(ArqQueue(_settings.redis_url, pool=ctx["redis"]))


async def resume_campaigns(ctx: dict[str, Any]) -> int:
    return await resume_stalled_campaigns(ArqQueue(_settings.redis_url, pool=ctx["redis"]))


class WorkerSettings:
    on_startup = startup
    on_shutdown = shutdown
    functions: ClassVar[list[Any]] = [
        ping,
        ingest_catalog,
        func(refresh_sheet, name=SYNC_SHEET, keep_result=0, max_tries=1),
        notify_manager,
        func(notify_owner, name=NOTIFY_OWNER),
        func(deliver_lead_webhook, name=DELIVER_WEBHOOK, keep_result=0, max_tries=MAX_ATTEMPTS),
        func(flush_customer, name=FLUSH, keep_result=0, max_tries=FLUSH_MAX_TRIES),
        func(meter_delivered_turn, name=METER_DELIVERED, keep_result=0),
        func(reindex_embeddings, name=REINDEX, keep_result=0),
        func(send_campaign, name=SEND_CAMPAIGN, keep_result=0),
        func(publish_post, name=PUBLISH_POST, keep_result=0),
        func(assemble_site, name=ASSEMBLE, keep_result=0, max_tries=1),
        func(self_check_bot, name=SELF_CHECK, keep_result=0, max_tries=1),
        func(process_chains, name=PROCESS_CHAINS, keep_result=0),
    ]
    cron_jobs: ClassVar[list[Any]] = [
        cron(reindex_all, minute=set(range(0, 60, 10)), run_at_startup=True),
        cron(refresh_sheets, minute=set(range(4, 60, 10))),
        cron(release_idle, minute=set(range(5, 60, 10))),
        cron(sweep_inbox, minute=set(range(1, 60, 2))),
        cron(run_automations, minute=set(range(7, 60, 10))),
        cron(resume_campaigns, minute=set(range(3, 60, 10))),
        cron(due_posts, minute=set(range(60))),
        cron(run_chains, minute=set(range(60))),
        cron(housekeeping, hour={22}, minute={30}),
    ]
    job_timeout = 1800
    health_check_interval = 30
    redis_settings = RedisSettings.from_dsn(_settings.redis_url)
