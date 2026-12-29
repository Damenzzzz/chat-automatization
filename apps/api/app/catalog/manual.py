import uuid

from app.catalog.normalize import clean_sku, clean_text, content_hash, name_hash, sku_norm
from app.models import Product


def clean_manual_sku(value: str | None) -> str | None:
    sku = clean_sku(value)
    return sku if sku_norm(sku) else None


def mark_for_reindex(product: Product) -> None:
    product.name_hash = name_hash(product.name)
    product.content_hash = content_hash(
        product.name, product.description, product.category, product.attributes
    )
    product.embedding_stale = True


def new_product(
    tenant_id: uuid.UUID,
    name: str,
    *,
    sku: str | None = None,
    category: str | None = None,
    description: str | None = None,
    price: int | None = None,
    stock: int | None = None,
    duration_min: int | None = None,
) -> Product:
    product = Product(
        tenant_id=tenant_id,
        name=name,
        sku=clean_manual_sku(sku),
        category=clean_text(category),
        description=clean_text(description),
        attributes={},
        price=price,
        stock=stock,
        duration_min=duration_min,
    )
    mark_for_reindex(product)
    return product
