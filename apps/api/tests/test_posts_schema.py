from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import get_sessionmaker, tenant_session
from app.models import Post
from tests.conftest import create_user


async def test_posts_rls_isolates_tenants(owner_engine: AsyncEngine) -> None:
    shop_a, _, _ = await create_user(owner_engine, tenant_name="Магазин А")
    shop_b, _, _ = await create_user(owner_engine, tenant_name="Магазин Б")

    async with tenant_session(shop_a) as session:
        post = Post(tenant_id=shop_a, topic="Привоз пионов")
        session.add(post)
        await session.flush()
        post_id = post.id

    async with tenant_session(shop_b) as session:
        assert await session.get(Post, post_id) is None
        assert list(await session.scalars(select(Post))) == []

    with pytest.raises(DBAPIError, match="row-level security"):
        async with tenant_session(shop_b) as session:
            await session.execute(
                text("INSERT INTO posts (tenant_id, topic) VALUES (:t, 'Чужой')"), {"t": shop_a}
            )


async def test_posts_reject_unknown_platform(owner_engine: AsyncEngine) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    with pytest.raises(IntegrityError):
        async with tenant_session(tenant_id) as session:
            session.add(Post(tenant_id=tenant_id, topic="Тема", platforms=["tiktok"]))
            await session.flush()


async def test_due_posts_finds_due_and_stalled(owner_engine: AsyncEngine) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    now = datetime.now(UTC)
    async with tenant_session(tenant_id) as session:
        due = Post(tenant_id=tenant_id, topic="Пора", status="scheduled", scheduled_at=now)
        later = Post(
            tenant_id=tenant_id,
            topic="Позже",
            status="scheduled",
            scheduled_at=now + timedelta(hours=1),
        )
        stalled = Post(tenant_id=tenant_id, topic="Завис", status="publishing", scheduled_at=now)
        fresh = Post(tenant_id=tenant_id, topic="Идёт", status="publishing", scheduled_at=now)
        session.add_all([due, later, stalled, fresh])
        await session.flush()
        await session.execute(
            update(Post).where(Post.id == stalled.id).values(updated_at=now - timedelta(minutes=30))
        )
        ids = {due.id: "scheduled", stalled.id: "publishing"}

    async with get_sessionmaker()() as session:
        rows = await session.execute(text("SELECT * FROM due_posts(10)"))
        found = {row.post_id: row.status for row in rows if row.tenant_id == tenant_id}
    assert found == ids
