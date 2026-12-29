"""Последняя автопроверка магазина: отчёт переживает закрытую вкладку."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import structlog
from pydantic import BaseModel, ValidationError
from redis.asyncio import Redis
from redis.exceptions import RedisError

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


async def last_check(redis: Redis, tenant_id: uuid.UUID) -> SavedCheck | None:
    raw = await redis.get(_key(tenant_id))
    if raw is None:
        return None
    try:
        return SavedCheck.model_validate_json(raw)
    except ValidationError:
        return None
