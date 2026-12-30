import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, TenantDb, require_role
from app.automations.base import Context, Deps
from app.chains.base import TEXT_LIMIT, Chain, Missing, chain_rows, is_enabled, read_settings
from app.chains.engine import StepDecidedError, approve, dismiss
from app.chains.registry import CHAINS
from app.core.ratelimit import limit
from app.models import Chain as ChainRow
from app.models import ChainStep, Customer, Tenant
from app.routers.automations import get_deps, get_light_deps

router = APIRouter(prefix="/chains", tags=["chains"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
ChainKind = Literal[
    "back_in_stock",
    "freed_slot",
    "after_purchase",
    "after_visit",
    "no_show",
    "new_product",
    "tender_won",
    "slow_lead",
    "question_repeat",
]
StepStatus = Literal["scheduled", "needs_owner", "done", "skipped", "failed", "dismissed"]
WAITING = ("scheduled", "needs_owner")
DECIDES_PER_HOUR = 120
LINK_HREF = {
    "lead": "/leads?id={}",
    "appointment": "/schedule?id={}",
    "post": "/posts?id={}",
    "product": "/products?id={}",
    "tender": "/tenders?id={}",
    "unanswered": "/knowledge?question={}",
    "catalog": "/products",
}


class ChainStats(BaseModel):
    done_30d: int
    waiting: int


class ChainOut(BaseModel):
    kind: ChainKind
    title: str
    when: str
    then: list[str]
    enabled: bool
    settings: dict[str, Any]
    defaults: dict[str, Any]
    missing: list[Missing]
    stats: ChainStats


class ChainIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None
    settings: dict[str, Any] | None = None


class StepCustomer(BaseModel):
    id: uuid.UUID
    name: str | None


class StepLink(BaseModel):
    type: str
    id: uuid.UUID | None
    href: str


class StepOut(BaseModel):
    id: uuid.UUID
    chain: ChainKind
    title: str
    summary: str
    status: StepStatus
    reason: str | None
    due_at: datetime
    done_at: datetime | None
    customer: StepCustomer | None
    link: StepLink | None
    message: str | None


class StepList(BaseModel):
    items: list[StepOut]
    total: int


class ApproveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str | None = Field(default=None, min_length=1, max_length=TEXT_LIMIT)


async def chain_stats(db: AsyncSession) -> dict[str, ChainStats]:
    since = datetime.now(UTC) - timedelta(days=30)
    rows = await db.execute(
        select(
            ChainStep.chain,
            func.count(case(((ChainStep.status == "done") & (ChainStep.done_at >= since), 1))),
            func.count(case((ChainStep.status.in_(WAITING), 1))),
        ).group_by(ChainStep.chain)
    )
    return {chain: ChainStats(done_30d=done, waiting=waiting) for chain, done, waiting in rows}


def chain_out(
    chain: Chain[Any], row: ChainRow | None, stats: ChainStats | None, missing: list[Missing]
) -> ChainOut:
    return ChainOut(
        kind=chain.kind,
        title=chain.title,
        when=chain.when,
        then=list(chain.then),
        enabled=is_enabled(chain, row),
        settings=read_settings(chain, row).model_dump(mode="json"),
        defaults=chain.settings_model().model_dump(mode="json"),
        missing=missing,
        stats=stats or ChainStats(done_30d=0, waiting=0),
    )


def link_of(step: ChainStep) -> StepLink | None:
    if step.link_type is None or step.link_type not in LINK_HREF:
        return None
    return StepLink(
        type=step.link_type, id=step.link_id, href=LINK_HREF[step.link_type].format(step.link_id)
    )


def step_out(step: ChainStep, customer_name: str | None) -> StepOut:
    return StepOut(
        id=step.id,
        chain=step.chain,
        title=CHAINS[step.chain].step_title(step.step),
        summary=step.summary,
        status=step.status,
        reason=step.reason,
        due_at=step.due_at,
        done_at=step.done_at,
        customer=StepCustomer(id=step.customer_id, name=customer_name)
        if step.customer_id
        else None,
        link=link_of(step),
        message=step.message,
    )


@router.get("")
async def list_chains(principal: Member, db: TenantDb) -> list[ChainOut]:
    rows, stats = await chain_rows(db), await chain_stats(db)
    needs = dict.fromkeys(need for chain in CHAINS.values() for need in chain.needs)
    gaps = {need: await need(db) for need in needs}
    return [
        chain_out(
            chain,
            rows.get(kind),
            stats.get(kind),
            [gap for need in chain.needs for gap in gaps[need]],
        )
        for kind, chain in CHAINS.items()
    ]


@router.put("/{kind}")
async def update_chain(kind: ChainKind, body: ChainIn, principal: Owner, db: TenantDb) -> ChainOut:
    chain = CHAINS[kind]
    row = (await chain_rows(db)).get(kind)
    settings = read_settings(chain, row)
    if body.settings is not None:
        try:
            settings = chain.settings_model.model_validate(
                settings.model_dump(mode="json") | body.settings
            )
        except ValidationError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "settings_invalid") from exc
    if row is None:
        row = ChainRow(tenant_id=principal.tenant_id, kind=kind, enabled=chain.default_enabled)
        db.add(row)
    if body.enabled is not None:
        row.enabled = body.enabled
    row.settings = settings.model_dump(mode="json")
    row.updated_at = datetime.now(UTC)
    await db.flush()
    return chain_out(chain, row, (await chain_stats(db)).get(kind), await chain.missing(db))


@router.get("/steps")
async def list_steps(
    principal: Member,
    db: TenantDb,
    status_: Annotated[StepStatus | None, Query(alias="status")] = None,
    chain: Annotated[ChainKind | None, Query()] = None,
    limit_: Annotated[int, Query(alias="limit", ge=1, le=100)] = 30,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> StepList:
    where: list[Any] = []
    if status_:
        where.append(ChainStep.status == status_)
    if chain:
        where.append(ChainStep.chain == chain)
    total = await db.scalar(select(func.count()).select_from(ChainStep).where(*where))
    rows = await db.execute(
        select(ChainStep, Customer.name)
        .outerjoin(Customer, Customer.id == ChainStep.customer_id)
        .where(*where)
        .order_by(ChainStep.created_at.desc(), ChainStep.id)
        .limit(limit_)
        .offset(offset)
    )
    return StepList(items=[step_out(step, name) for step, name in rows], total=total or 0)


async def load_step(db: AsyncSession, step_id: uuid.UUID) -> ChainStep:
    step = await db.get(ChainStep, step_id, with_for_update=True)
    if step is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "step_not_found")
    return step


async def customer_name(db: AsyncSession, step: ChainStep) -> str | None:
    if step.customer_id is None:
        return None
    return await db.scalar(select(Customer.name).where(Customer.id == step.customer_id))


@router.post("/steps/{step_id}/approve")
async def approve_step(
    step_id: uuid.UUID,
    principal: Member,
    db: TenantDb,
    deps: Annotated[Deps, Depends(get_deps)],
    body: ApproveIn | None = None,
) -> StepOut:
    await limit(deps.redis, f"rl:chain-decide:{principal.tenant_id}", DECIDES_PER_HOUR, 3600)
    step = await load_step(db, step_id)
    if step.status == "needs_owner" and step.message and await db.scalar(select(Tenant.bot_paused)):
        raise HTTPException(status.HTTP_409_CONFLICT, "bot_paused")
    ctx = Context(db, principal.tenant_id, datetime.now(UTC), {}, deps, "manual")
    user_id = None if principal.actor_id else principal.user_id
    try:
        await approve(ctx, step, body.text if body else None, user_id)
    except StepDecidedError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, "step_decided") from exc
    await db.flush()
    return step_out(step, await customer_name(db, step))


@router.post("/steps/{step_id}/dismiss")
async def dismiss_step(
    step_id: uuid.UUID,
    principal: Member,
    db: TenantDb,
    deps: Annotated[Deps, Depends(get_light_deps)],
) -> StepOut:
    step = await load_step(db, step_id)
    ctx = Context(db, principal.tenant_id, datetime.now(UTC), {}, deps, "manual")
    try:
        dismiss(ctx, step, None if principal.actor_id else principal.user_id)
    except StepDecidedError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, "step_decided") from exc
    await db.flush()
    return step_out(step, await customer_name(db, step))
