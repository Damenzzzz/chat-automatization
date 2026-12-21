import json
import uuid
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.auth.cookies import ACCESS_COOKIE
from app.auth.tokens import AccessClaims, create_access_token
from app.core.config import get_settings
from app.db.session import tenant_session
from app.integrations import delivery
from app.integrations.transport import DeliveryResult, post_webhook
from app.models import AuditLog, Lead
from app.seed import DEMO_TENANT_ID
from tests.agent_helpers import make_conversation
from tests.conftest import FakeSender, create_user, login, random_phone

PATH = "/integrations/webhook"
SETTINGS = {"url": "https://1.1.1.1/webhook", "events": ["lead.created"], "is_active": True}


async def test_owner_config_and_rotate(
    client: httpx.AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, sender: FakeSender
) -> None:
    assert (await client.get(PATH)).json() == {"webhook": None}
    created = await client.put(PATH, json=SETTINGS)
    assert created.is_success
    assert created.headers["Cache-Control"] == "no-store"
    first = created.json()["secret"]
    async with tenant_session(owner) as db:
        config = await delivery.webhook_config(db)
        assert config is not None and first.encode() not in config.secret_enc

    assert (await client.get(PATH)).json()["webhook"]["url"] == SETTINGS["url"]
    assert first not in (await client.get(PATH)).text
    saved = await client.put(PATH, json={**SETTINGS, "is_active": False})
    assert saved.is_success and "secret" not in saved.json()
    rotated = await client.post(f"{PATH}/secret")
    assert rotated.is_success and rotated.json()["secret"] != first
    assert rotated.json()["secret"] not in (await client.get(PATH)).text
    invalid = await client.put(PATH, json={**SETTINGS, "url": "https://127.0.0.1"})
    assert (invalid.status_code, invalid.json()) == (422, {"detail": "webhook_url_private"})

    _, _, phone = await create_user(owner_engine, tenant_id=owner, role="manager")
    assert (await login(client, sender, phone)).is_success
    for method, suffix in [
        ("GET", ""),
        ("PUT", ""),
        ("DELETE", ""),
        ("POST", "/secret"),
        ("POST", "/test"),
        ("GET", "/deliveries"),
    ]:
        res = await client.request(method, f"{PATH}{suffix}", json=SETTINGS)
        assert res.status_code == 403


async def test_ping_history_and_tenant_isolation(
    client: httpx.AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    sender: FakeSender,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bodies: list[dict[str, Any]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(202, text="private response")

    async def post(
        url: str, secret: str, event: str, delivery_id: uuid.UUID, timestamp: str, body: bytes
    ) -> DeliveryResult:
        return await post_webhook(
            url, secret, event, delivery_id, timestamp, body, transport=httpx.MockTransport(handle)
        )

    monkeypatch.setattr(delivery, "post_webhook", post)
    assert (await client.put(PATH, json=SETTINGS)).is_success
    result = await client.post(f"{PATH}/test")
    assert result.json() == {"status_code": 202, "success": True, "failure": None}
    assert bodies[0]["event"] == "ping"
    assert bodies[0]["lead"] is None
    assert bodies[0]["shop"]["id"] == str(owner)

    _, conversation = await make_conversation(owner_engine, owner)
    phone = random_phone()
    async with tenant_session(owner) as db:
        lead = Lead(tenant_id=owner, conversation_id=conversation, contact_phone=phone)
        db.add(lead)
        await db.flush()
    await delivery.deliver_lead_webhook(
        {}, str(owner), "lead.created", str(lead.id), str(uuid.uuid4())
    )
    assert bodies[-1]["lead"]["contact_phone"] == phone
    history = await client.get(f"{PATH}/deliveries", params={"limit": 1})
    [row] = history.json()
    assert row["lead_id"] == str(lead.id) and row["event"] == "lead.created" and row["success"]
    assert phone not in history.text and "private response" not in history.text
    assert set(row) == {
        "id",
        "delivery_id",
        "event",
        "lead_id",
        "attempt",
        "created_at",
        "status_code",
        "success",
        "failure",
    }

    other, _, other_phone = await create_user(owner_engine)
    original_cookies = dict(client.cookies)
    assert (await login(client, sender, other_phone)).is_success
    assert (await client.get(PATH)).json() == {"webhook": None}
    assert (await client.get(f"{PATH}/deliveries")).json() == []
    assert (await client.put(PATH, json=SETTINGS)).is_success
    await delivery.deliver_lead_webhook(
        {}, str(other), "lead.created", str(lead.id), str(uuid.uuid4())
    )
    assert len(bodies) == 2
    assert (await client.delete(PATH)).status_code == 204
    assert (await client.get(PATH)).json() == {"webhook": None}
    client.cookies.clear()
    client.cookies.update(original_cookies)
    assert (await client.get(PATH)).json()["webhook"]["is_active"]


async def test_demo_read_only(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "demo_enabled", True)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO tenants (id, name) VALUES (:id, 'Демо') ON CONFLICT DO NOTHING"),
            {"id": DEMO_TENANT_ID},
        )
    tenant, user, _ = await create_user(owner_engine, tenant_id=DEMO_TENANT_ID)
    client.cookies.set(
        ACCESS_COOKIE, create_access_token(AccessClaims(user, tenant, "owner"), settings)
    )
    assert (await client.get(PATH)).is_success
    assert (await client.get(f"{PATH}/deliveries")).is_success
    for method, suffix in [("PUT", ""), ("DELETE", ""), ("POST", "/test"), ("POST", "/secret")]:
        res = await client.request(method, f"{PATH}{suffix}", json=SETTINGS)
        assert (res.status_code, res.json()["detail"]) == (403, "demo_read_only")


async def test_ping_rate_limit(
    client: httpx.AsyncClient, owner: uuid.UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.core.ratelimit.time", SimpleNamespace(time=lambda: 0))
    for _ in range(6):
        assert (await client.post(f"{PATH}/test")).status_code == 404
    assert (await client.post(f"{PATH}/test")).status_code == 429


async def test_impersonated_webhook_write_only_audits_action(
    client: httpx.AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    tenant, admin, _ = await create_user(owner_engine, role="admin")
    token = create_access_token(
        AccessClaims(admin, tenant, "admin", impersonating=owner), get_settings()
    )
    client.cookies.clear()
    client.cookies.set(ACCESS_COOKIE, token)
    result = await client.put(PATH, json=SETTINGS)
    assert result.is_success
    assert (await client.get(PATH)).is_success
    async with tenant_session(owner) as db:
        audit = (await db.scalars(select(AuditLog))).one()
        assert audit.actor_id == admin
        assert audit.action == f"PUT {PATH}"
        assert audit.details == {"impersonation": True}
