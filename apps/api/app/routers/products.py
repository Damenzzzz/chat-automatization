import csv
import io
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import ColumnElement, Row, func, or_, select
from sqlalchemy.exc import IntegrityError

from app.auth.deps import Principal, TenantDb, require_role
from app.catalog.manual import clean_manual_sku, mark_for_reindex, new_product
from app.catalog.normalize import clean_text
from app.catalog.photos import (
    UPLOADS_PER_HOUR,
    cabinet_image,
    drop_photo,
    load_photo,
    photo_response,
    store_photo,
)
from app.chains.events import emit
from app.chains.waits import add_wait
from app.core.images import PHOTO_MAX_BYTES, ImageRejectedError
from app.core.queue import Queue, enqueue_reindex, get_queue
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.core.storage import Storage, get_storage
from app.models import Conversation, Customer, Product, ProductWait
from app.photos import PhotoError
from app.routers.leads import csv_cell

router = APIRouter(prefix="/products", tags=["catalog"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
ProductQueue = Annotated[Queue, Depends(get_queue)]
ProductStorage = Annotated[Storage, Depends(get_storage)]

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
    image: str | None
    indexed: bool
    updated_at: datetime


class ProductList(BaseModel):
    total: int
    items: list[CatalogProduct]
    waiting: dict[str, int] = Field(default_factory=dict)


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
    Product.photo_key,
    (Product.embedding.is_not(None) & Product.embedding_stale.is_(False)).label("indexed"),
    Product.updated_at,
)


def _product_out(row: Row[Any]) -> CatalogProduct:
    fields = dict(row._mapping)
    image = cabinet_image(row.id, fields.pop("photo_key"), row.images)
    return CatalogProduct(**fields, image=image)


def back_in_stock(old: int | None, new: int | None) -> bool:
    return old == 0 and new is not None and new > 0


def _clean_name(value: str | None) -> str:
    name = clean_text(value)
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "product_name_required")
    return name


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
    return _product_out(row)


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
    items = [_product_out(r) for r in rows]
    counts = await db.execute(
        select(ProductWait.product_id, func.count())
        .where(ProductWait.product_id.in_([i.id for i in items]), ProductWait.status == "active")
        .group_by(ProductWait.product_id)
    )
    return ProductList(
        total=total or 0,
        items=items,
        waiting={str(product_id): count for product_id, count in counts},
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
    return _product_out(row)


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_product(
    body: ProductCreate,
    principal: Owner,
    db: TenantDb,
    queue: ProductQueue,
    background: BackgroundTasks,
) -> CatalogProduct:
    await limit(get_redis(), f"product-create:{principal.tenant_id}", 120, 3600)
    product = new_product(
        principal.tenant_id,
        _clean_name(body.name),
        sku=body.sku,
        category=body.category,
        description=body.description,
        price=body.price,
        stock=body.stock,
        duration_min=body.duration_min,
    )
    db.add(product)
    await _flush_product(db)
    emit(db, "product.created", product)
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
        changes["sku"] = clean_manual_sku(body.sku)
    for field in changes.keys() & {"category", "description"}:
        changes[field] = clean_text(changes[field])

    product = await db.get(Product, product_id, with_for_update=True)
    if product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "product_not_found")
    text_changed = any(
        getattr(product, field) != changes[field] for field in TEXT_FIELDS & changes.keys()
    )
    old_stock = product.stock
    for field, value in changes.items():
        setattr(product, field, value)
    if "is_active" in changes:
        product.missing_since = None
    product.updated_at = datetime.now(UTC)
    if text_changed:
        mark_for_reindex(product)
    await _flush_product(db)
    if back_in_stock(old_stock, product.stock):
        emit(db, "product.back_in_stock", product, {"stock": product.stock})
    if text_changed:
        background.add_task(enqueue_reindex, queue, principal.tenant_id, deduplicate=False)
    return await _read_product(db, product_id)


PHOTO_ERRORS = {
    "image_too_large": status.HTTP_413_CONTENT_TOO_LARGE,
    "storage_unavailable": status.HTTP_503_SERVICE_UNAVAILABLE,
}


async def _locked_product(db: TenantDb, product_id: uuid.UUID) -> Product:
    product = await db.get(Product, product_id, with_for_update=True)
    if product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "product_not_found")
    return product


@router.put("/{product_id}/photo")
async def upload_photo(
    product_id: uuid.UUID,
    principal: Owner,
    db: TenantDb,
    storage: ProductStorage,
    background: BackgroundTasks,
    file: Annotated[UploadFile, File()],
) -> CatalogProduct:
    await limit(get_redis(), f"product-photo:{principal.tenant_id}", UPLOADS_PER_HOUR, 3600)
    product = await _locked_product(db, product_id)
    try:
        previous = await store_photo(storage, product, await file.read(PHOTO_MAX_BYTES + 1))
    except (ImageRejectedError, PhotoError) as exc:
        code = PHOTO_ERRORS.get(str(exc), status.HTTP_415_UNSUPPORTED_MEDIA_TYPE)
        raise HTTPException(code, str(exc)) from None
    product.updated_at = datetime.now(UTC)
    await db.flush()
    if previous:
        background.add_task(drop_photo, storage, previous)
    return await _read_product(db, product_id)


@router.delete("/{product_id}/photo")
async def remove_photo(
    product_id: uuid.UUID,
    principal: Owner,
    db: TenantDb,
    storage: ProductStorage,
    background: BackgroundTasks,
) -> CatalogProduct:
    product = await _locked_product(db, product_id)
    if product.photo_key:
        background.add_task(drop_photo, storage, product.photo_key)
        product.photo_key = None
        product.updated_at = datetime.now(UTC)
        await db.flush()
    return await _read_product(db, product_id)


@router.get("/{product_id}/photo", response_class=Response)
async def get_photo(
    product_id: uuid.UUID, principal: Member, db: TenantDb, storage: ProductStorage
) -> Response:
    key = await db.scalar(select(Product.photo_key).where(Product.id == product_id))
    data = await load_photo(storage, key) if key else None
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "photo_not_found")
    return photo_response(data, "private")


class WaitCustomer(BaseModel):
    id: uuid.UUID
    name: str | None
    channel: str


class WaitOut(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    customer: WaitCustomer
    status: str
    created_at: datetime
    notified_at: datetime | None


class WaitIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    customer_id: uuid.UUID


async def _wait_rows(db: TenantDb, *where: ColumnElement[bool]) -> list[WaitOut]:
    rows = await db.execute(
        select(ProductWait, Customer.name, Customer.channel)
        .join(Customer, Customer.id == ProductWait.customer_id)
        .where(*where)
        .order_by(ProductWait.created_at.desc(), ProductWait.id)
        .limit(200)
    )
    return [
        WaitOut(
            id=wait.id,
            product_id=wait.product_id,
            customer=WaitCustomer(id=wait.customer_id, name=name, channel=channel),
            status=wait.status,
            created_at=wait.created_at,
            notified_at=wait.notified_at,
        )
        for wait, name, channel in rows
    ]


@router.get("/{product_id}/waits")
async def list_waits(product_id: uuid.UUID, principal: Member, db: TenantDb) -> list[WaitOut]:
    if await db.get(Product, product_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "product_not_found")
    return await _wait_rows(db, ProductWait.product_id == product_id)


@router.post("/{product_id}/waits", status_code=status.HTTP_201_CREATED)
async def create_wait(
    product_id: uuid.UUID, body: WaitIn, principal: Member, db: TenantDb
) -> WaitOut:
    if await db.get(Product, product_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "product_not_found")
    conversation_id = await db.scalar(
        select(Conversation.id)
        .where(Conversation.customer_id == body.customer_id, Conversation.sandbox.is_(False))
        .order_by(Conversation.last_message_at.desc().nulls_last(), Conversation.created_at.desc())
        .limit(1)
    )
    if conversation_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "customer_not_found")
    wait = await add_wait(db, principal.tenant_id, product_id, body.customer_id, conversation_id)
    if wait is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "already_waiting")
    return (await _wait_rows(db, ProductWait.id == wait))[0]


@router.delete("/waits/{wait_id}", status_code=status.HTTP_204_NO_CONTENT)
async def cancel_wait(wait_id: uuid.UUID, principal: Member, db: TenantDb) -> Response:
    wait = await db.get(ProductWait, wait_id, with_for_update=True)
    if wait is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "wait_not_found")
    if wait.status == "active":
        wait.status = "cancelled"
        wait.updated_at = datetime.now(UTC)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
