import uuid
from dataclasses import dataclass

import pytest
from sqlalchemy import CursorResult, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.base import Base
from app.db.session import get_sessionmaker, tenant_session
from tests.conftest import APP_USER


@dataclass
class Shop:
    tenant_id: uuid.UUID
    product_id: uuid.UUID


async def _shop(engine: AsyncEngine, name: str) -> Shop:
    async with engine.begin() as conn:
        tenant_id = await conn.scalar(
            text("INSERT INTO tenants (name) VALUES (:n) RETURNING id"), {"n": name}
        )
        product_id = await conn.scalar(
            text(
                "INSERT INTO products (tenant_id, name, price, stock) "
                "VALUES (:t, :n, 10000, 3) RETURNING id"
            ),
            {"t": tenant_id, "n": f"Букет {name}"},
        )
    return Shop(tenant_id, product_id)


@pytest.fixture
async def shops(owner_engine: AsyncEngine) -> tuple[Shop, Shop]:
    return await _shop(owner_engine, "A"), await _shop(owner_engine, "B")


async def test_tenant_sees_only_own_rows(shops: tuple[Shop, Shop]) -> None:
    a, _ = shops
    async with tenant_session(a.tenant_id) as session:
        products = set((await session.scalars(text("SELECT id FROM products"))).all())
        tenants = set((await session.scalars(text("SELECT id FROM tenants"))).all())

    assert products == {a.product_id}
    assert tenants == {a.tenant_id}


async def test_tenant_cannot_modify_other_tenant(
    shops: tuple[Shop, Shop], owner_engine: AsyncEngine
) -> None:
    a, b = shops
    async with tenant_session(a.tenant_id) as session:
        updated: CursorResult[tuple[()]] = await session.execute(  # type: ignore[assignment]
            text("UPDATE products SET price = 1 WHERE id = :id"), {"id": b.product_id}
        )
        deleted: CursorResult[tuple[()]] = await session.execute(  # type: ignore[assignment]
            text("DELETE FROM products WHERE id = :id"), {"id": b.product_id}
        )
    assert updated.rowcount == 0
    assert deleted.rowcount == 0

    async with owner_engine.connect() as conn:
        price = await conn.scalar(
            text("SELECT price FROM products WHERE id = :id"), {"id": b.product_id}
        )
    assert price == 10000


async def test_tenant_cannot_insert_into_other_tenant(shops: tuple[Shop, Shop]) -> None:
    a, b = shops
    with pytest.raises(DBAPIError, match="row-level security"):
        async with tenant_session(a.tenant_id) as session:
            await session.execute(
                text("INSERT INTO products (tenant_id, name) VALUES (:t, 'чужой')"),
                {"t": b.tenant_id},
            )


async def test_no_tenant_context_sees_nothing(shops: tuple[Shop, Shop]) -> None:
    async with get_sessionmaker()() as session:
        count = await session.scalar(text("SELECT count(*) FROM products"))
    assert count == 0


async def test_app_role_cannot_change_ledger(shops: tuple[Shop, Shop]) -> None:
    a, _ = shops
    async with tenant_session(a.tenant_id) as session:
        await session.execute(
            text("INSERT INTO ledger (tenant_id, type, amount_kzt) VALUES (:t, 'topup', 5000)"),
            {"t": a.tenant_id},
        )
    with pytest.raises(DBAPIError, match="permission denied"):
        async with tenant_session(a.tenant_id) as session:
            await session.execute(text("UPDATE ledger SET amount_kzt = 1"))


INSERT_ONLY = {"ledger", "audit_log"}


async def test_every_table_isolates_tenants(owner_engine: AsyncEngine) -> None:
    """Обход идёт по самой базе: таблица без модели или с чужим условием тоже должна попасться."""
    async with owner_engine.connect() as conn:
        tables = await conn.execute(
            text(
                "SELECT c.relname, c.relrowsecurity, r.rolname AS owner FROM pg_class c "
                "JOIN pg_roles r ON r.oid = c.relowner "
                "WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') "
                "AND c.relnamespace = 'public'::regnamespace AND c.relname <> 'alembic_version'"
            )
        )
        found = {t.relname: t for t in tables}
        rows = await conn.execute(
            text(
                "SELECT tablename, policyname, permissive, cmd, roles::text[] AS roles, "
                "qual, with_check FROM pg_policies WHERE schemaname = 'public'"
            )
        )
        policies: dict[str, list[tuple[object, ...]]] = {}
        for p in rows:
            policies.setdefault(p.tablename, []).append(tuple(p)[1:])
        bypass = await conn.scalar(
            text("SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = :r"),
            {"r": APP_USER},
        )

    assert bypass is False
    assert set(found) == set(Base.metadata.tables)
    for name, table in found.items():
        column = "id" if name == "tenants" else "tenant_id"
        own = f"({column} = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)"
        assert table.relrowsecurity, name
        assert table.owner != APP_USER, name
        assert policies.get(name) == [
            ("tenant_isolation", "PERMISSIVE", "ALL", ["public"], own, own)
        ], name


async def test_app_role_grants(owner_engine: AsyncEngine) -> None:
    async with owner_engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT table_name, array_agg(privilege_type::text) AS granted "
                "FROM information_schema.role_table_grants "
                "WHERE grantee = :r AND table_schema = 'public' GROUP BY table_name"
            ),
            {"r": APP_USER},
        )
        grants = {r.table_name: set(r.granted) for r in rows}

    assert set(grants) == set(Base.metadata.tables)
    for name, granted in grants.items():
        assert {"SELECT", "INSERT"} <= granted <= {"SELECT", "INSERT", "UPDATE", "DELETE"}, name
        if name in INSERT_ONLY:
            assert granted == {"SELECT", "INSERT"}, name


async def test_definer_functions_are_locked_down(owner_engine: AsyncEngine) -> None:
    async with owner_engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT p.proname, p.proconfig, "
                "has_function_privilege('public', p.oid, 'EXECUTE') AS open_to_all "
                "FROM pg_proc p WHERE p.prosecdef AND p.pronamespace = 'public'::regnamespace"
            )
        )
        functions = list(rows)

    assert functions
    for f in functions:
        assert f.proconfig == ["search_path=public, pg_temp"], f.proname
        assert f.open_to_all is False, f.proname
