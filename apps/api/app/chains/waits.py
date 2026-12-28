import uuid

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Chain, ProductWait


async def add_wait(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    product_id: uuid.UUID,
    customer_id: uuid.UUID,
    conversation_id: uuid.UUID | None,
) -> uuid.UUID | None:
    """Покупатель ждёт товар; вторая активная запись на ту же пару не появится."""
    wait_id: uuid.UUID | None = await session.scalar(
        insert(ProductWait)
        .values(
            tenant_id=tenant_id,
            product_id=product_id,
            customer_id=customer_id,
            conversation_id=conversation_id,
        )
        .on_conflict_do_nothing(
            # Литерал, не параметр: общий план Postgres не узнаёт частичный индекс по $1.
            index_elements=["product_id", "customer_id"],
            index_where=text("status = 'active'"),
        )
        .returning(ProductWait.id)
    )
    return wait_id


async def waits_enabled(session: AsyncSession) -> bool:
    return bool(await session.scalar(select(Chain.enabled).where(Chain.kind == "back_in_stock")))
