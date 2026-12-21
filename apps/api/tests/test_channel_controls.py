import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import get_settings
from tests.channel_helpers import make_channel
from tests.conftest import FakeSender, create_user, login


async def test_patch_channel_renames_pauses_and_resumes(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await make_channel(
        owner_engine, owner, type_="telegram", credentials={"token": "t"}
    )

    renamed = await client.patch(f"/channels/{channel_id}", json={"name": "  Основной бот  "})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Основной бот"
    assert renamed.json()["paused"] is False

    paused = await client.patch(f"/channels/{channel_id}", json={"paused": True})
    assert paused.status_code == 200
    assert paused.json()["paused"] is True
    assert paused.json()["name"] == "Основной бот"

    [listed] = (await client.get("/channels")).json()
    assert listed["paused"] is True
    assert listed["name"] == "Основной бот"

    resumed = await client.patch(f"/channels/{channel_id}", json={"paused": False})
    assert resumed.status_code == 200
    assert resumed.json()["paused"] is False


async def test_patch_channel_rejects_empty_name(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await make_channel(owner_engine, owner, type_="web", domain="pion.kz")
    blank = await client.patch(f"/channels/{channel_id}", json={"name": "   "})
    assert blank.status_code == 422


async def test_patch_channel_respects_roles_and_tenant_isolation(
    client: AsyncClient,
    owner: uuid.UUID,
    sender: FakeSender,
    owner_engine: AsyncEngine,
) -> None:
    own_channel = await make_channel(owner_engine, owner, type_="web", domain="own.kz")
    other_tenant, _, _ = await create_user(owner_engine, tenant_name="Чужой")
    foreign_channel = await make_channel(owner_engine, other_tenant, type_="web", domain="other.kz")

    assert (
        await client.patch(f"/channels/{foreign_channel}", json={"paused": True})
    ).status_code == 404

    _, _, manager_phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, manager_phone)
    assert (
        await client.patch(f"/channels/{own_channel}", json={"paused": True})
    ).status_code == 403


async def test_patch_channel_is_blocked_in_demo(
    client: AsyncClient,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    assert (await client.post("/demo/login")).status_code == 200
    me = (await client.get("/me")).json()
    channel_id = await make_channel(
        owner_engine, uuid.UUID(me["tenant_id"]), type_="web", domain="demo.kz"
    )
    response = await client.patch(f"/channels/{channel_id}", json={"paused": True})
    assert response.status_code == 403
    assert response.json()["detail"] == "demo_read_only"


async def test_disabled_channel_is_hidden_from_list_and_patch(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await make_channel(
        owner_engine, owner, type_="telegram", credentials={"token": "t"}
    )
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE channels SET status = 'disabled' WHERE id = :id"), {"id": channel_id}
        )
    assert (await client.get("/channels")).json() == []
    assert (await client.patch(f"/channels/{channel_id}", json={"paused": True})).status_code == 404
    assert (await client.post(f"/channels/{channel_id}/check")).status_code == 404
