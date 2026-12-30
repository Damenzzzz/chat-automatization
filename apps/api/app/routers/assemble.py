from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field
from redis.asyncio import Redis

from app.assemble.apply import ApplyIn, ApplyOut, apply_draft
from app.assemble.draft import AssembleOut
from app.assemble.fetch import SiteError, check_url
from app.assemble.service import AssembleRunningError, clear_state, load_state, start
from app.auth.deps import Principal, TenantDb, audit_impersonation, require_role
from app.core.queue import Queue, enqueue_reindex, get_queue
from app.core.ratelimit import limit
from app.core.redis import get_redis

router = APIRouter(prefix="/bot-assemble", tags=["bot-assemble"])

Owner = Annotated[Principal, Depends(require_role("owner"))]
RedisDep = Annotated[Redis, Depends(get_redis)]
AUDIT = Depends(audit_impersonation)
RUNS_PER_HOUR = 5
RUNS_PER_DAY = 15


class AssembleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(min_length=3, max_length=500)


@router.post("", status_code=status.HTTP_202_ACCEPTED, dependencies=[AUDIT])
async def start_assemble(
    body: AssembleIn,
    principal: Owner,
    redis: RedisDep,
    queue: Annotated[Queue, Depends(get_queue)],
) -> AssembleOut:
    tenant = principal.tenant_id
    await limit(redis, f"bot-assemble:{tenant}", RUNS_PER_HOUR, 3600)
    await limit(redis, f"bot-assemble-day:{tenant}", RUNS_PER_DAY, 86400)
    try:
        url = await check_url(body.url)
    except SiteError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, exc.code) from None
    try:
        state = await start(redis, queue, tenant, url)
    except AssembleRunningError:
        raise HTTPException(status.HTTP_409_CONFLICT, "assemble_running") from None
    return state.public()


@router.get("")
async def get_assemble(principal: Owner, redis: RedisDep) -> AssembleOut:
    return (await load_state(redis, principal.tenant_id)).public()


@router.post("/apply")
async def apply_assemble(
    body: ApplyIn,
    principal: Owner,
    db: TenantDb,
    redis: RedisDep,
    queue: Annotated[Queue, Depends(get_queue)],
    background: BackgroundTasks,
) -> ApplyOut:
    state = await load_state(redis, principal.tenant_id)
    if state.status != "ready" or state.draft is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "assemble_no_draft")
    result = await apply_draft(db, principal, state.draft, body)
    if result.articles_added or result.products_added:
        background.add_task(enqueue_reindex, queue, principal.tenant_id)
    return result


@router.delete("", status_code=status.HTTP_204_NO_CONTENT, dependencies=[AUDIT])
async def clear_assemble(principal: Owner, redis: RedisDep) -> Response:
    await clear_state(redis, principal.tenant_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
