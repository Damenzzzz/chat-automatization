import uuid
from functools import lru_cache
from typing import Any, Protocol

from arq import ArqRedis, create_pool
from arq.connections import RedisSettings

from app.core.config import get_settings

REINDEX = "reindex_embeddings"


class Queue(Protocol):
    async def enqueue(
        self, function: str, *args: Any, job_id: str | None = None, defer_by: float | None = None
    ) -> None: ...


class ArqQueue:
    def __init__(self, redis_url: str, *, pool: ArqRedis | None = None) -> None:
        self.redis_url = redis_url
        self._pool = pool

    async def enqueue(
        self, function: str, *args: Any, job_id: str | None = None, defer_by: float | None = None
    ) -> None:
        if self._pool is None:
            self._pool = await create_pool(RedisSettings.from_dsn(self.redis_url))
        await self._pool.enqueue_job(function, *args, _job_id=job_id, _defer_by=defer_by)


async def enqueue_reindex(
    queue: Queue, tenant_id: uuid.UUID | str, *, deduplicate: bool = True
) -> None:
    job_id = f"reindex:{tenant_id}" if deduplicate else None
    await queue.enqueue(REINDEX, str(tenant_id), job_id=job_id)


@lru_cache
def get_queue() -> Queue:
    return ArqQueue(get_settings().redis_url)
