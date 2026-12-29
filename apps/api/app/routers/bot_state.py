from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from redis.asyncio import Redis
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.checks import last_check
from app.analytics.questions import open_questions
from app.auth.deps import Principal, TenantDb, require_role
from app.billing.ledger import estimated_reply_price
from app.chains.base import chain_rows, is_enabled
from app.chains.registry import CHAINS
from app.core.redis import get_redis
from app.models import BotProfile, Channel, KbChunk, Product, Tenant, Unanswered
from app.routers.billing import balance_summary

router = APIRouter(tags=["bot-profile"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]

BotStatus = Literal["answering", "paused", "no_channel", "no_balance"]


# Страница базы знаний показывает последние 30 дней, считая сегодняшний.
UNANSWERED_FOR = timedelta(days=29)


class ProductsPart(BaseModel):
    total: int
    without_price: int


class KnowledgePart(BaseModel):
    total: int
    unanswered: int


class ProfilePart(BaseModel):
    version: int
    saved_at: datetime


class CheckPart(BaseModel):
    correct: int
    total: int
    checked_at: datetime
    outdated: bool


class ChannelsPart(BaseModel):
    working: int
    paused: int
    broken: int
    pending: int


class ChainsPart(BaseModel):
    enabled: int
    total: int


class BotStateOut(BaseModel):
    status: BotStatus
    balance_kzt: int
    days_left: int | None
    products: ProductsPart
    knowledge: KnowledgePart
    profile: ProfilePart | None
    check: CheckPart | None
    channels: ChannelsPart
    chains: ChainsPart


def bot_status(*, paused: bool, working: int, balance: int, reply_price: int) -> BotStatus:
    if paused:
        return "paused"
    if working == 0:
        return "no_channel"
    if balance <= 0 or balance < reply_price:
        return "no_balance"
    return "answering"


async def _channels(db: AsyncSession) -> ChannelsPart:
    rows = (await db.execute(select(Channel.status, Channel.paused))).all()
    return ChannelsPart(
        working=sum(1 for status, paused in rows if status == "active" and not paused),
        paused=sum(1 for status, paused in rows if status == "active" and paused),
        broken=sum(1 for status, _ in rows if status == "error"),
        pending=sum(1 for status, _ in rows if status == "pending"),
    )


@router.get("/bot-state")
async def bot_state(
    principal: Member, db: TenantDb, redis: Annotated[Redis, Depends(get_redis)]
) -> BotStateOut:
    channels = await _channels(db)
    money = await balance_summary(db)
    products, without_price = (
        await db.execute(
            select(func.count(), func.count().filter(Product.price.is_(None))).where(
                Product.is_active
            )
        )
    ).one()
    profile = (
        await db.execute(
            select(BotProfile.version, BotProfile.created_at).where(BotProfile.is_active)
        )
    ).one_or_none()
    version = profile.version if profile else None
    check = await last_check(redis, principal.tenant_id)
    rows = await chain_rows(db)
    return BotStateOut(
        status=bot_status(
            paused=bool(
                await db.scalar(select(Tenant.bot_paused).where(Tenant.id == principal.tenant_id))
            ),
            working=channels.working,
            balance=money.balance_kzt,
            reply_price=await estimated_reply_price(db),
        ),
        balance_kzt=money.balance_kzt,
        days_left=money.days_left,
        products=ProductsPart(total=products, without_price=without_price),
        knowledge=KnowledgePart(
            total=await db.scalar(select(func.count()).select_from(KbChunk)) or 0,
            unanswered=await db.scalar(
                select(func.count())
                .select_from(Unanswered)
                .where(*open_questions(datetime.now(UTC) - UNANSWERED_FOR))
            )
            or 0,
        ),
        profile=ProfilePart(version=profile.version, saved_at=profile.created_at)
        if profile
        else None,
        check=CheckPart(
            correct=check.report["correct"],
            total=check.report["total"],
            checked_at=check.checked_at,
            outdated=check.profile_version != version,
        )
        if check
        else None,
        channels=channels,
        chains=ChainsPart(
            enabled=sum(1 for kind, chain in CHAINS.items() if is_enabled(chain, rows.get(kind))),
            total=len(CHAINS),
        ),
    )
