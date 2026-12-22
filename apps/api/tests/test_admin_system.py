import asyncio
import json
import time
import uuid

import httpx
import pytest
from alembic.script import ScriptDirectory
from arq.constants import default_queue_name, health_check_key_suffix
from fastapi import FastAPI
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.admin import system as admin_system
from app.core.config import get_settings
from app.db.session import tenant_session
from app.mlclient import MLClient, get_ml_client
from tests.billing_helpers import login_admin
from tests.conftest import FakeSender, alembic_config, create_user


async def test_owner_cannot_read_system(client: AsyncClient, owner: uuid.UUID) -> None:
    response = await client.get("/admin/system")
    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden"}


async def test_db_info_closed_to_shop_sessions(owner_engine: AsyncEngine) -> None:
    shop, *_ = await create_user(owner_engine)
    async with tenant_session(shop) as session:
        rows = (await session.execute(text("SELECT * FROM admin_db_info()"))).all()
    assert rows == []


async def test_system_status_happy_path_and_no_secrets(
    client: AsyncClient,
    sender: FakeSender,
    app: FastAPI,
    redis: Redis,
) -> None:
    await login_admin(client, sender)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/health"
        return httpx.Response(
            200,
            json={
                "status": "ok",
                "embedder": {"backend": "qwen3", "model": "Qwen3", "loaded": True},
                "reranker": {"backend": "bge-m3", "model": "BGE", "loaded": True},
                "asr": {"backend": "whisper", "model": "large-v3-turbo", "loaded": False},
            },
        )

    ml = MLClient("http://ml.test", transport=httpx.MockTransport(handler))
    app.dependency_overrides[get_ml_client] = lambda: ml

    old_score = int((time.time() - 10) * 1000)
    await redis.zadd(default_queue_name, {"job-1": old_score})
    await redis.set(f"{default_queue_name}{health_check_key_suffix}", "ok")

    response = await client.get("/admin/system")
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["postgres"]["ok"] is True
    assert body["postgres"]["latency_ms"] >= 0
    assert body["postgres"]["db_size_bytes"] > 0
    head = ScriptDirectory.from_config(alembic_config()).get_current_head()
    assert body["postgres"]["migration_version"] == head
    assert body["postgres"]["migration_version"] == (
        ScriptDirectory.from_config(alembic_config()).get_current_head()
    )

    assert body["redis"]["ok"] is True
    assert body["redis"]["latency_ms"] >= 0
    assert body["redis"]["used_memory_bytes"] > 0

    assert body["arq"]["ok"] is True
    assert body["arq"]["queued"] == 1
    assert body["arq"]["oldest_age_seconds"] >= 9
    assert body["arq"]["worker_alive"] is True

    assert body["ml"] == {
        "ok": True,
        "status": "ok",
        "embedder": {"backend": "qwen3", "loaded": True, "model": "Qwen3"},
        "reranker": {"backend": "bge-m3", "loaded": True, "model": "BGE"},
        "asr": {"backend": "whisper", "loaded": False, "model": "large-v3-turbo"},
    }

    assert body["config"] == {
        "gemini": False,
        "fernet": True,
        "smtp": False,
        "sentry": False,
        "s3": True,
    }

    raw = json.dumps(body)
    settings = get_settings()
    for secret in (
        settings.jwt_secret.get_secret_value(),
        settings.fernet_key.get_secret_value(),
        settings.database_url,
        settings.redis_url,
        settings.s3_endpoint_url,
        settings.ml_url,
    ):
        assert secret not in raw


async def test_system_survives_ml_and_redis_failures(
    client: AsyncClient,
    sender: FakeSender,
    app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await login_admin(client, sender)

    def fail_ml(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("ml down", request=request)

    ml = MLClient("http://ml.test", transport=httpx.MockTransport(fail_ml))
    app.dependency_overrides[get_ml_client] = lambda: ml

    class BrokenRedis:
        async def ping(self) -> bool:
            raise ConnectionError("redis down")

    monkeypatch.setattr("app.routers.admin.get_redis", lambda: BrokenRedis())

    response = await client.get("/admin/system")
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["postgres"]["ok"] is True
    assert body["redis"] == {"ok": False, "latency_ms": None, "used_memory_bytes": None}
    assert body["arq"] == {
        "ok": False,
        "queued": None,
        "oldest_age_seconds": None,
        "worker_alive": False,
    }
    assert body["ml"] == {
        "ok": False,
        "status": "unavailable",
        "embedder": None,
        "reranker": None,
        "asr": None,
    }


async def test_system_ml_timeout_returns_unavailable(
    client: AsyncClient,
    sender: FakeSender,
    app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await login_admin(client, sender)
    monkeypatch.setattr(admin_system, "CHECK_TIMEOUT", 0.05)

    class HangingML(MLClient):
        async def health(self) -> dict[str, object]:
            await asyncio.sleep(1.0)
            return {"status": "ok"}

    app.dependency_overrides[get_ml_client] = lambda: HangingML("http://ml.test")

    response = await client.get("/admin/system")
    assert response.status_code == 200
    assert response.json()["ml"]["ok"] is False
    assert response.json()["ml"]["status"] == "unavailable"
