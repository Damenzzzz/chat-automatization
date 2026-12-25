import uuid
from typing import Any

from app.automations.base import Context
from app.chains.registry import CHAINS
from app.chains.steps import deliver, finish
from app.models import ChainStep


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
