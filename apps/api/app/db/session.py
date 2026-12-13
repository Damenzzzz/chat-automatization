import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import lru_cache

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import Pool

from app.core.config import get_settings


def make_engine(url: str, *, poolclass: type[Pool] | None = None) -> AsyncEngine:
    # параметры запроса — текст покупателя и телефоны, в тексте ошибок им не место
    return create_async_engine(url, pool_pre_ping=True, hide_parameters=True, poolclass=poolclass)


@lru_cache
def get_engine() -> AsyncEngine:
    return make_engine(get_settings().database_url)


@lru_cache
def get_sessionmaker() -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(get_engine(), expire_on_commit=False)


async def get_session() -> AsyncIterator[AsyncSession]:
    async with get_sessionmaker()() as session:
        yield session


@asynccontextmanager
async def tenant_session(tenant_id: uuid.UUID) -> AsyncIterator[AsyncSession]:
    async with get_sessionmaker()() as session, session.begin():
        await session.execute(select(func.set_config("app.tenant_id", str(tenant_id), True)))
        yield session
