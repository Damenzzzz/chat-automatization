import uuid
from datetime import UTC, datetime, timedelta

import structlog
from redis.asyncio import Redis

from app.assemble.draft import AssembleState, Progress
from app.assemble.extract import extract
from app.assemble.fetch import SiteError, SiteReader
from app.core.queue import Queue
from app.llm import LLM, LLMError

log = structlog.get_logger()

ASSEMBLE = "assemble_site"
TTL_SECONDS = 24 * 3600
STUCK_AFTER = timedelta(minutes=10)


class AssembleRunningError(Exception):
    pass


def state_key(tenant_id: uuid.UUID) -> str:
    return f"bot-assemble:{tenant_id}"


async def load_state(redis: Redis, tenant_id: uuid.UUID) -> AssembleState:
    raw = await redis.get(state_key(tenant_id))
    if not raw:
        return AssembleState()
    try:
        return AssembleState.model_validate_json(raw)
    except ValueError:
        return AssembleState()


async def save_state(redis: Redis, tenant_id: uuid.UUID, state: AssembleState) -> None:
    await redis.set(state_key(tenant_id), state.model_dump_json(), ex=TTL_SECONDS)


async def clear_state(redis: Redis, tenant_id: uuid.UUID) -> None:
    await redis.delete(state_key(tenant_id))


def is_running(state: AssembleState, now: datetime) -> bool:
    return (
        state.status == "reading"
        and state.started_at is not None
        and now - state.started_at < STUCK_AFTER
    )


async def start(redis: Redis, queue: Queue, tenant_id: uuid.UUID, url: str) -> AssembleState:
    now = datetime.now(UTC)
    if is_running(await load_state(redis, tenant_id), now):
        raise AssembleRunningError
    run_id = uuid.uuid4().hex
    state = AssembleState(
        status="reading", run_id=run_id, url=url, progress=Progress(), started_at=now
    )
    await save_state(redis, tenant_id, state)
    await queue.enqueue(ASSEMBLE, str(tenant_id), job_id=f"assemble:{tenant_id}:{run_id}")
    return state


async def _save_if_current(redis: Redis, tenant_id: uuid.UUID, state: AssembleState) -> bool:
    current = await load_state(redis, tenant_id)
    if current.run_id != state.run_id or current.status != "reading":
        return False
    await save_state(redis, tenant_id, state)
    return True


async def run(
    tenant_id: uuid.UUID,
    redis: Redis,
    llm: LLM | None,
    reader: SiteReader | None = None,
) -> AssembleState | None:
    state = await load_state(redis, tenant_id)
    if state.status != "reading" or not state.run_id or not state.url:
        return None
    reader = reader or SiteReader()
    progress = state.progress or Progress()

    async def report(read: int, limit: int) -> None:
        state.progress = progress.model_copy(
            update={"stage": "pages", "pages_read": read, "pages_limit": limit}
        )
        await _save_if_current(redis, tenant_id, state)

    try:
        site = await reader.read(state.url, report)
        state.progress = (state.progress or progress).model_copy(update={"stage": "thinking"})
        if not await _save_if_current(redis, tenant_id, state):
            return None
        draft = await extract(llm, site, tenant_id)
        state.status, state.draft, state.error = "ready", draft, None
        log.info(
            "assemble.done",
            tenant_id=str(tenant_id),
            pages=draft.pages,
            articles=len(draft.articles),
            products=len(draft.products),
            rules=len(draft.rules),
            dropped=draft.dropped,
        )
    except SiteError as exc:
        state.status, state.error = "failed", exc.code
        log.info("assemble.site_failed", tenant_id=str(tenant_id), reason=exc.code)
    except LLMError:
        state.status, state.error = "failed", "assemble_llm_failed"
    except Exception:
        log.exception("assemble.failed", tenant_id=str(tenant_id))
        state.status, state.error = "failed", "assemble_failed"
    state.finished_at = datetime.now(UTC)
    current = await load_state(redis, tenant_id)
    if current.run_id != state.run_id:
        return None
    await save_state(redis, tenant_id, state)
    return state
