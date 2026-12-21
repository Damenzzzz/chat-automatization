import asyncio
import time
import uuid
from typing import Any

from arq.constants import default_queue_name, health_check_key_suffix
from cryptography.fernet import Fernet
from pydantic import BaseModel
from redis.asyncio import Redis
from sqlalchemy import text

from app.core.config import Settings
from app.db.session import tenant_session
from app.mlclient import MLClient

CHECK_TIMEOUT = 2.5
ML_TIMEOUT = 2.0
ARQ_HEALTH_KEY = f"{default_queue_name}{health_check_key_suffix}"


class PostgresStatus(BaseModel):
    ok: bool
    latency_ms: int | None = None
    db_size_bytes: int | None = None
    migration_version: str | None = None


class RedisStatus(BaseModel):
    ok: bool
    latency_ms: int | None = None
    used_memory_bytes: int | None = None


class ArqStatus(BaseModel):
    ok: bool
    queued: int | None = None
    oldest_age_seconds: int | None = None
    worker_alive: bool = False


class MLModelStatus(BaseModel):
    backend: str | None = None
    loaded: bool = False
    model: str | None = None


class MLStatus(BaseModel):
    ok: bool
    status: str
    embedder: MLModelStatus | None = None
    reranker: MLModelStatus | None = None
    asr: MLModelStatus | None = None


class ConfigStatus(BaseModel):
    gemini: bool
    fernet: bool
    smtp: bool
    sentry: bool
    s3: bool


class AdminSystemOut(BaseModel):
    checked_at_ms: int
    postgres: PostgresStatus
    redis: RedisStatus
    arq: ArqStatus
    ml: MLStatus
    config: ConfigStatus


def _fernet_configured(settings: Settings) -> bool:
    key = settings.fernet_key.get_secret_value().strip()
    if not key:
        return False
    try:
        Fernet(key)
    except ValueError:
        return False
    return True


def _config_status(settings: Settings) -> ConfigStatus:
    return ConfigStatus(
        gemini=bool(settings.gemini_api_key and settings.gemini_api_key.get_secret_value().strip()),
        fernet=_fernet_configured(settings),
        smtp=bool(settings.smtp_host and settings.smtp_host.strip()),
        sentry=bool(settings.sentry_dsn.get_secret_value().strip()),
        s3=bool(
            settings.s3_endpoint_url.strip()
            and settings.s3_access_key.get_secret_value().strip()
            and settings.s3_secret_key.get_secret_value().strip()
            and settings.s3_bucket.strip()
        ),
    )


async def _check_postgres(tenant_id: uuid.UUID) -> PostgresStatus:
    started = time.perf_counter()
    try:
        async with asyncio.timeout(CHECK_TIMEOUT):
            async with tenant_session(tenant_id) as session:
                row = (
                    (await session.execute(text("SELECT * FROM admin_db_info()"))).mappings().one()
                )
    except Exception:
        return PostgresStatus(ok=False)
    latency_ms = round((time.perf_counter() - started) * 1000)
    return PostgresStatus(
        ok=True,
        latency_ms=latency_ms,
        db_size_bytes=int(row["db_size_bytes"]) if row["db_size_bytes"] is not None else None,
        migration_version=row["migration_version"],
    )


async def _check_redis_and_arq(redis: Redis) -> tuple[RedisStatus, ArqStatus]:
    started = time.perf_counter()
    try:
        async with asyncio.timeout(CHECK_TIMEOUT):
            await redis.ping()
            latency_ms = round((time.perf_counter() - started) * 1000)
            mem_info, queued, oldest, alive = await asyncio.gather(
                redis.info("memory"),
                redis.zcard(default_queue_name),
                redis.zrange(default_queue_name, 0, 0, withscores=True),
                redis.exists(ARQ_HEALTH_KEY),
            )
    except Exception:
        return RedisStatus(ok=False), ArqStatus(ok=False, worker_alive=False)

    used_memory = mem_info.get("used_memory") if isinstance(mem_info, dict) else None
    oldest_age: int | None = None
    if oldest:
        score_ms = float(oldest[0][1])
        oldest_age = max(0, int((time.time() * 1000 - score_ms) / 1000))
    return (
        RedisStatus(
            ok=True,
            latency_ms=latency_ms,
            used_memory_bytes=int(used_memory) if used_memory is not None else None,
        ),
        ArqStatus(
            ok=True,
            queued=int(queued),
            oldest_age_seconds=oldest_age,
            worker_alive=bool(alive),
        ),
    )


def _ml_model(raw: Any) -> MLModelStatus | None:
    if not isinstance(raw, dict):
        return None
    backend = raw.get("backend")
    model = raw.get("model")
    return MLModelStatus(
        backend=str(backend) if backend is not None else None,
        loaded=bool(raw.get("loaded", False)),
        model=str(model) if model is not None else None,
    )


async def _check_ml(ml: MLClient) -> MLStatus:
    try:
        async with asyncio.timeout(CHECK_TIMEOUT):
            data = await ml.health()
    except Exception:
        return MLStatus(ok=False, status="unavailable")
    if not isinstance(data, dict):
        return MLStatus(ok=False, status="unavailable")
    raw_status = str(data.get("status") or "unknown")
    return MLStatus(
        ok=raw_status == "ok",
        status=raw_status,
        embedder=_ml_model(data.get("embedder")),
        reranker=_ml_model(data.get("reranker")),
        asr=_ml_model(data.get("asr")),
    )


async def collect_system_status(
    tenant_id: uuid.UUID,
    redis: Redis,
    ml: MLClient,
    settings: Settings,
) -> AdminSystemOut:
    pg_res, redis_arq_res, ml_res = await asyncio.gather(
        _check_postgres(tenant_id),
        _check_redis_and_arq(redis),
        _check_ml(ml),
    )
    redis_status, arq_status = redis_arq_res
    return AdminSystemOut(
        checked_at_ms=int(time.time() * 1000),
        postgres=pg_res,
        redis=redis_status,
        arq=arq_status,
        ml=ml_res,
        config=_config_status(settings),
    )
