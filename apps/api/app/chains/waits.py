import uuid

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ProductWait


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
            index_elements=["product_id", "customer_id"], index_where=ProductWait.status == "active"
        )
        .returning(ProductWait.id)
    )
    return wait_id
