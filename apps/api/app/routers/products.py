import csv
import io
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.exc import IntegrityError

from app.auth.deps import Principal, TenantDb, require_role
from app.catalog.normalize import clean_sku, clean_text, content_hash, name_hash, sku_norm
from app.core.queue import Queue, enqueue_reindex, get_queue
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.models import Product
from app.routers.leads import csv_cell

router = APIRouter(prefix="/products", tags=["catalog"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
ProductQueue = Annotated[Queue, Depends(get_queue)]

ProductName = Annotated[str, Field(min_length=1, max_length=300)]
ProductSku = Annotated[str, Field(max_length=100)]
ProductCategory = Annotated[str, Field(max_length=200)]


class CatalogProduct(BaseModel):
    id: uuid.UUID
    name: str
    sku: str | None
    category: str | None
    description: str | None
    attributes: dict[str, Any]
    price: int | None
    stock: int | None
    duration_min: int | None
    images: list[str]
    indexed: bool
    updated_at: datetime


class ProductList(BaseModel):
    total: int
    items: list[CatalogProduct]


class ProductCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: ProductName
    sku: ProductSku | None = None
    category: ProductCategory | None = None
    description: str | None = None
    price: int | None = Field(default=None, strict=True, ge=0, le=1_000_000_000)
    stock: int | None = Field(default=None, strict=True, ge=0, le=1_000_000)
    duration_min: int | None = Field(default=None, strict=True, ge=5, le=1440)


class ProductPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: ProductName | None = None
    sku: ProductSku | None = None
    category: ProductCategory | None = None
    description: str | None = None

    price: int | None = Field(default=None, ge=0, le=1_000_000_000)
    stock: int | None = Field(default=None, ge=0, le=1_000_000)
    duration_min: int | None = Field(default=None, ge=5, le=1440)
    is_active: bool | None = None


TEXT_FIELDS = frozenset({"name", "sku", "category", "description"})


COLUMNS = (
    Product.id,
    Product.name,
    Product.sku,
    Product.category,
    Product.description,
    Product.attributes,
    Product.price,
    Product.stock,
    Product.duration_min,
    Product.images,
    (Product.embedding.is_not(None) & Product.embedding_stale.is_(False)).label("indexed"),
    Product.updated_at,
)


def _clean_name(value: str | None) -> str:
    name = clean_text(value)
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "product_name_required")
    return name


def _clean_sku(value: str | None) -> str | None:
    sku = clean_sku(value)
    return sku if sku_norm(sku) else None


def _mark_for_reindex(product: Product) -> None:
    product.name_hash = name_hash(product.name)
    product.content_hash = content_hash(
        product.name, product.description, product.category, product.attributes
    )
    product.embedding_stale = True


async def _flush_product(db: TenantDb) -> None:
    try:
        await db.flush()
    except IntegrityError as exc:
        constraint = getattr(exc.driver_exception, "constraint_name", None)
        if constraint == "uq_products_tenant_id_sku_norm":
            raise HTTPException(status.HTTP_409_CONFLICT, "sku_taken") from exc
        if constraint == "uq_products_tenant_id_name_hash":
            raise HTTPException(status.HTTP_409_CONFLICT, "product_name_taken") from exc
        raise


async def _read_product(db: TenantDb, product_id: uuid.UUID) -> CatalogProduct:
    row = (await db.execute(select(*COLUMNS).where(Product.id == product_id))).one()
    return CatalogProduct.model_validate(row, from_attributes=True)


@router.get("")
async def list_products(
    principal: Member,
    db: TenantDb,
    q: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> ProductList:
    where: list[ColumnElement[bool]] = [Product.is_active.is_(True)]
    if q and q.strip():
        needle = q.strip()
        where.append(
            or_(
                Product.name.icontains(needle, autoescape=True),
                Product.sku.icontains(needle, autoescape=True),
            )
        )
    total = await db.scalar(select(func.count()).select_from(Product).where(*where))
    rows = await db.execute(
        select(*COLUMNS)
        .where(*where)
        .order_by(Product.name, Product.id)
        .limit(limit)
        .offset(offset)
    )
    return ProductList(
        total=total or 0,
        items=[CatalogProduct.model_validate(r, from_attributes=True) for r in rows],
    )


EXPORT_COLUMNS = ["Артикул", "Наименование", "Цена", "Остаток", "Категория", "Описание", "Фото"]


@router.get("/export")
async def export_products(principal: Member, db: TenantDb) -> Response:
    products = (
        await db.scalars(
            select(Product).where(Product.is_active.is_(True)).order_by(Product.name, Product.id)
        )
    ).all()
    extra = sorted({key for p in products for key in (p.attributes or {})} - set(EXPORT_COLUMNS))
    buffer = io.StringIO()
    writer = csv.writer(buffer, delimiter=";")
    writer.writerow([csv_cell(c) for c in EXPORT_COLUMNS + extra])
    for p in products:
        attributes = p.attributes or {}
        cells = [
            p.sku,
            p.name,
            p.price,
            p.stock,
            p.category,
            p.description,
            " ".join(p.images or []),
            *(attributes.get(key) for key in extra),
        ]
        writer.writerow([csv_cell(cell) for cell in cells])
    return Response(
        content=buffer.getvalue().encode("utf-8-sig"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="catalog.csv"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/{product_id}")
async def get_product(product_id: uuid.UUID, principal: Member, db: TenantDb) -> CatalogProduct:
    row = (
        await db.execute(
            select(*COLUMNS).where(Product.id == product_id, Product.is_active.is_(True))
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "product_not_found")
    return CatalogProduct.model_validate(row, from_attributes=True)


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_product(
    body: ProductCreate,
    principal: Owner,
    db: TenantDb,
    queue: ProductQueue,
    background: BackgroundTasks,
) -> CatalogProduct:
    await limit(get_redis(), f"product-create:{principal.tenant_id}", 120, 3600)
    product = Product(
        tenant_id=principal.tenant_id,
        name=_clean_name(body.name),
        sku=_clean_sku(body.sku),
        category=clean_text(body.category),
        description=clean_text(body.description),
        attributes={},
        price=body.price,
        stock=body.stock,
        duration_min=body.duration_min,
    )
    _mark_for_reindex(product)
    db.add(product)
    await _flush_product(db)
    background.add_task(enqueue_reindex, queue, principal.tenant_id, deduplicate=False)
    return await _read_product(db, product.id)


@router.patch("/{product_id}")
async def update_product(
    product_id: uuid.UUID,
    body: ProductPatch,
    principal: Owner,
    db: TenantDb,
    queue: ProductQueue,
    background: BackgroundTasks,
) -> CatalogProduct:
    changes = body.model_dump(include=body.model_fields_set)
    if changes.get("is_active", True) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "is_active_required")
    if not changes:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "nothing_to_update")

    if "name" in changes:
        changes["name"] = _clean_name(body.name)
    if "sku" in changes:
        changes["sku"] = _clean_sku(body.sku)
    for field in changes.keys() & {"category", "description"}:
        changes[field] = clean_text(changes[field])

    product = await db.get(Product, product_id, with_for_update=True)
    if product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "product_not_found")
    text_changed = any(
        getattr(product, field) != changes[field] for field in TEXT_FIELDS & changes.keys()
    )
    for field, value in changes.items():
        setattr(product, field, value)
    product.updated_at = datetime.now(UTC)
    if text_changed:
        _mark_for_reindex(product)
    await _flush_product(db)
    if text_changed:
        background.add_task(enqueue_reindex, queue, principal.tenant_id, deduplicate=False)
    return await _read_product(db, product_id)
