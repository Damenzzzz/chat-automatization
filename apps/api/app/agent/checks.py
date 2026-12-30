"""Последняя автопроверка магазина: отчёт переживает закрытую вкладку."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import structlog
from pydantic import BaseModel, ValidationError
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select

from app.agent.runtime import Agent
from app.agent.sandbox import autotest
from app.db.session import tenant_session
from app.llm import LLM
from app.models import BotProfile

KEEP = timedelta(days=30)
log = structlog.get_logger()


class SavedCheck(BaseModel):
    checked_at: datetime
    profile_version: int | None
    report: dict[str, Any]


def _key(tenant_id: uuid.UUID) -> str:
    return f"sandbox:last-check:{tenant_id}"


async def save_check(
    redis: Redis, tenant_id: uuid.UUID, profile_version: int | None, report: dict[str, Any]
) -> SavedCheck:
    saved = SavedCheck(checked_at=datetime.now(UTC), profile_version=profile_version, report=report)
    try:
        await redis.set(_key(tenant_id), saved.model_dump_json(), ex=KEEP)
    except RedisError:
        log.warning("autotest.not_saved")
    return saved


def public_usage(entry: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in entry.items() if key != "thought_tokens"}


async def run_check(
    agent: Agent, llm: LLM, redis: Redis, tenant_id: uuid.UUID, count: int
) -> dict[str, Any]:
    async with tenant_session(tenant_id) as session:
        version = await session.scalar(select(BotProfile.version).where(BotProfile.is_active))
    report = await autotest(agent, llm, tenant_id, count)
    report["plan_usage"] = public_usage(report["plan_usage"])
    for item in report["items"]:
        item["usage"] = [public_usage(entry) for entry in item["usage"]]
    await save_check(redis, tenant_id, version, report)
    return report


async def last_check(redis: Redis, tenant_id: uuid.UUID) -> SavedCheck | None:
    raw = await redis.get(_key(tenant_id))
    if raw is None:
        return None
    try:
        return SavedCheck.model_validate_json(raw)
    except ValidationError:
        return None
