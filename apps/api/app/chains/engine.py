import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import structlog
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import Context, Deps
from app.chains.base import Plan, chain_rows, is_enabled, read_settings
from app.chains.registry import CHAINS
from app.chains.steps import deliver, finish
from app.core.poke import poke
from app.db.session import get_sessionmaker, tenant_session
from app.models import ChainStep, ShopEvent

log = structlog.get_logger()


class StepDecidedError(Exception):
    pass


async def approve(
    ctx: Context, step: ChainStep, text: str | None, user_id: uuid.UUID | None
) -> ChainStep:
    if step.status != "needs_owner":
        raise StepDecidedError
    step.decided_by = user_id
    if step.message is None:
        finish(step, "done", ctx.now)
        return step
    chain: Any = CHAINS[step.chain]
    body = (text or step.message).strip()
    if await deliver(ctx, step, body, marketing=chain.marketing) == "done":
        await chain.sent(ctx, step)
    return step


def dismiss(ctx: Context, step: ChainStep, user_id: uuid.UUID | None) -> ChainStep:
    if step.status not in ("needs_owner", "scheduled"):
        raise StepDecidedError
    step.decided_by = user_id
    finish(step, "dismissed", ctx.now, reason=step.reason)
    return step


EVENT_BATCH = 200
STEP_BATCH = 50
STALE_DEFER = timedelta(hours=1)


async def plan_events(tenant_id: uuid.UUID, deps: Deps, now: datetime) -> int:
    async with tenant_session(tenant_id) as session:
        events = list(
            await session.scalars(
                select(ShopEvent)
                .where(ShopEvent.handled_at.is_(None))
                .order_by(ShopEvent.created_at, ShopEvent.id)
                .limit(EVENT_BATCH)
                .with_for_update(skip_locked=True)
            )
        )
        if not events:
            return 0
        rows = await chain_rows(session)
        ctx = Context(session, tenant_id, now, {}, deps, "event")
        handled = 0
        for event in events:
            waiting = False
            for chain in CHAINS.values():
                row = rows.get(chain.kind)
                if event.kind not in chain.events or not is_enabled(chain, row):
                    continue
                try:
                    async with session.begin_nested():
                        plans = await chain.plan(ctx, event, read_settings(chain, row))
                        if plans is None and now - event.created_at < STALE_DEFER:
                            waiting = True
                            continue
                        for plan in plans or []:
                            await add_step(session, tenant_id, chain.kind, event, plan)
                except Exception:
                    log.exception("chains.plan_failed", chain=chain.kind, event_id=str(event.id))
            if not waiting:
                event.handled_at = now
                handled += 1
        return handled


async def add_step(
    session: AsyncSession, tenant_id: uuid.UUID, chain: str, event: ShopEvent, plan: Plan
) -> None:
    await session.execute(
        insert(ChainStep)
        .values(
            tenant_id=tenant_id,
            chain=chain,
            event_id=event.id,
            step=plan.step,
            customer_id=plan.customer_id,
            due_at=plan.due_at,
            summary=plan.summary,
            link_type=plan.link_type,
            link_id=plan.link_id,
            details=plan.details,
        )
        .on_conflict_do_nothing(index_elements=["event_id", "chain", "step"])
    )


async def run_steps(tenant_id: uuid.UUID, deps: Deps, now: datetime) -> int:
    async with tenant_session(tenant_id) as session:
        steps = list(
            await session.scalars(
                select(ChainStep)
                .where(ChainStep.status == "scheduled", ChainStep.due_at <= now)
                .order_by(ChainStep.due_at, ChainStep.id)
                .limit(STEP_BATCH)
                .with_for_update(skip_locked=True)
            )
        )
        if not steps:
            return 0
        rows = await chain_rows(session)
        ctx = Context(session, tenant_id, now, {}, deps, "schedule")
        for step in steps:
            step_id, chain = step.id, CHAINS[step.chain]
            row = rows.get(chain.kind)
            if not is_enabled(chain, row):
                finish(step, "skipped", now, reason="цепочка выключена")
                continue
            try:
                async with session.begin_nested():
                    await chain.run(ctx, step, read_settings(chain, row))
            except Exception:
                log.exception("chains.step_failed", chain=chain.kind, step_id=str(step_id))
                await session.refresh(step)
                finish(step, "failed", now, reason="ошибка при выполнении")
        return len(steps)


async def process_tenant(tenant_id: uuid.UUID, deps: Deps, now: datetime | None = None) -> int:
    moment = now or datetime.now(UTC)
    planned = await plan_events(tenant_id, deps, moment)
    ran = await run_steps(tenant_id, deps, moment)
    if planned or ran:
        await poke(tenant_id)
    return planned + ran


async def due_chains() -> list[uuid.UUID]:
    async with get_sessionmaker()() as session:
        return list(await session.scalars(text("SELECT tenant_id FROM due_chains()")))


async def run_due(deps: Deps) -> int:
    done = 0
    for tenant_id in await due_chains():
        try:
            done += await process_tenant(tenant_id, deps)
        except Exception:
            log.exception("chains.tenant_failed", tenant_id=str(tenant_id))
    return done


async def purge_events(keep_days: int) -> int:
    async with get_sessionmaker()() as session, session.begin():
        removed = await session.scalar(text("SELECT purge_shop_events(:days)"), {"days": keep_days})
    return int(removed or 0)
