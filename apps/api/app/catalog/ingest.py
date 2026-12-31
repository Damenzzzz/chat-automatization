import re
import uuid
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from typing import Any

import structlog
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.catalog.mapping import ATTRIBUTE_PREFIX
from app.catalog.normalize import (
    NormalizeError,
    clean_sku,
    clean_text,
    content_hash,
    name_hash,
    parse_images,
    parse_price,
    parse_stock,
    sku_norm,
)
from app.catalog.reader import FILE_ERRORS, FileFormatError, Row, is_empty, open_table
from app.chains.events import emit
from app.core.config import get_settings
from app.core.storage import Storage
from app.db.session import tenant_session
from app.models import CatalogSource, IngestJob, Product

log = structlog.get_logger()

BATCH_SIZE = 500
MAX_STORED_ERRORS = 1000
MAX_SKU_LEN = 100
MAX_CATEGORY_LEN = 200
SUMMARY_ROW = re.compile(
    r"^(?:всего|итого|итог|общий итог|подитог|барлығы|жиыны|total|subtotal|grand total)"
    r"(?:"
    r"\s*[:.\-–—]*"
    r"|(?:\s*[:.\-–—]\s*|\s+)(?:"
    r"\d[\d\s.,'()\-]*"
    r"(?:\s*(?:тг\.?|тенге|теңге|kzt|₸|шт\.?|штук|ед\.?|дана|позиц\w*|товар\w*|наименован\w*))?"
    r"|(?:по\s+\S.*|наименований\b.*|товаров\b.*|позиций\b.*|к\s+оплате\b.*|\(шт\)\b.*|шт\.?\b.*)"
    r")"
    r")$",
    re.IGNORECASE,
)


@dataclass
class ParsedRow:
    row: int
    name: str
    sku: str | None
    sku_norm: str | None
    price: int | None
    stock: int | None
    category: str | None
    description: str | None
    images: list[str]
    attributes: dict[str, str]
    provided: frozenset[str] = frozenset()
    sheet: str | None = None

    @property
    def name_hash(self) -> str:
        return name_hash(self.name)

    @property
    def key(self) -> tuple[str, str]:
        return ("sku", self.sku_norm) if self.sku_norm else ("name", self.name_hash)


@dataclass
class Stats:
    created: int = 0
    updated: int = 0
    unchanged: int = 0
    skipped_empty: int = 0
    errors: int = 0


@dataclass
class Progress:
    stats: Stats = field(default_factory=Stats)
    errors: list[dict[str, Any]] = field(default_factory=list)
    rows_done: int = 0
    touched: set[uuid.UUID] = field(default_factory=set)
    unread: set[tuple[str, str]] = field(default_factory=set)
    truncated: bool = False
    failed: bool = False

    def error(self, row: int | None, reason: str, sheet: str | None = None) -> None:
        self.stats.errors += 1
        if len(self.errors) < MAX_STORED_ERRORS:
            item: dict[str, Any] = {"row": row, "reason": reason}
            if sheet:
                item["sheet"] = sheet
            self.errors.append(item)


def failure_reason(exc: Exception) -> str:
    if isinstance(exc, FileFormatError):
        return FILE_ERRORS.get(str(exc), FILE_ERRORS["bad_xlsx"])
    if isinstance(exc, NormalizeError):
        return str(exc)
    return "импорт прерван из-за сбоя на нашей стороне — загрузите файл ещё раз"


def build_index(headers: list[str], mapping: dict[str, Any]) -> dict[int, str]:
    return {i: mapping[h] for i, h in enumerate(headers) if mapping.get(h)}


def provided_fields(index: dict[int, str]) -> frozenset[str]:
    return frozenset(
        "attributes" if target.startswith(ATTRIBUTE_PREFIX) else target for target in index.values()
    )


def parse_row(number: int, row: Row, index: dict[int, str]) -> ParsedRow:
    raw: dict[str, Any] = {}
    attributes: dict[str, str] = {}
    for i, target in index.items():
        if target.startswith(ATTRIBUTE_PREFIX):
            value = clean_text(row[i])
            if value is not None:
                attributes[target.removeprefix(ATTRIBUTE_PREFIX)] = value
        else:
            raw[target] = row[i]

    name = clean_text(raw.get("name"))
    if name is None:
        raise NormalizeError("нет названия товара — заполните колонку с названием")
    sku = clean_sku(raw.get("sku"))
    norm_sku = sku_norm(sku)
    if norm_sku is None:
        sku = None
        if SUMMARY_ROW.fullmatch(name):
            raise NormalizeError("итоговая строка пропущена")
    elif sku is not None and len(sku) > MAX_SKU_LEN:
        raise NormalizeError(
            f"артикул длиннее {MAX_SKU_LEN} символов — сократите его или проверьте колонку"
        )
    category = clean_text(raw.get("category"))
    if category is not None:
        category = category[:MAX_CATEGORY_LEN]
    return ParsedRow(
        row=number,
        name=name[:500],
        sku=sku,
        sku_norm=norm_sku,
        price=parse_price(raw.get("price")),
        stock=parse_stock(raw.get("stock")),
        category=category,
        description=clean_text(raw.get("description")),
        images=parse_images(raw.get("image_url")),
        attributes=attributes,
        provided=provided_fields(index),
    )


def _is_repeated_header(row: Row, index: dict[int, str], headers: list[str]) -> bool:
    mapped = [i for i in index if i < len(headers)]
    if len(mapped) < 2:
        return False
    return all(clean_text(row[i]) == clean_text(headers[i]) for i in mapped)


async def _existing(
    session: AsyncSession, batch: list[ParsedRow]
) -> tuple[dict[tuple[str, str], Product], set[tuple[str, str]]]:
    found: dict[tuple[str, str], Product] = {}
    ambiguous: set[tuple[str, str]] = set()
    same_name: dict[str, list[Product]] = defaultdict(list)
    skus = [r.sku_norm for r in batch if r.sku_norm]
    names = [r.name_hash for r in batch if not r.sku_norm]
    without_sku_column = bool(batch) and "sku" not in batch[0].provided
    if skus:
        for p in await session.scalars(select(Product).where(Product.sku_norm.in_(skus))):
            found[("sku", p.sku_norm or "")] = p
    if names:
        query = select(Product).where(Product.name_hash.in_(names))
        if not without_sku_column:
            query = query.where(Product.sku_norm.is_(None))
        for p in await session.scalars(query):
            same_name[p.name_hash or ""].append(p)
    for key, products in same_name.items():
        exact = [p for p in products if p.sku_norm is None]
        if exact or len(products) == 1:
            found[("name", key)] = (exact or products)[0]
        else:
            ambiguous.add(("name", key))
    return found, ambiguous


def _apply(product: Product, row: ParsedRow, source_id: uuid.UUID, *, sync: bool) -> bool:
    """Меняет только те поля, для которых в файле есть колонка."""

    def pick(field: str, new: Any, old: Any) -> Any:
        return new if field in row.provided else old

    description = pick("description", row.description, product.description)
    category = pick("category", row.category, product.category)
    attributes = pick("attributes", row.attributes, product.attributes)
    new_hash = content_hash(row.name, description, category, attributes)
    static_changed = product.content_hash != new_hash
    dynamic = {
        "price": pick("price", row.price, product.price),
        "stock": pick("stock", row.stock, product.stock),
        "images": pick("image_url", row.images, product.images),
        "sku": pick("sku", row.sku, product.sku),
        # Обновление по расписанию не возвращает товар, который магазин снял сам.
        "is_active": True if not sync or product.missing_since else product.is_active,
        "missing_since": None,
    }
    dynamic_changed = any(getattr(product, key) != value for key, value in dynamic.items())
    product.source_id = source_id
    if static_changed:
        product.name = row.name
        product.name_hash = row.name_hash
        product.description = description
        product.category = category
        product.attributes = attributes
        product.content_hash = new_hash
        product.embedding_stale = True
    if dynamic_changed:
        for key, value in dynamic.items():
            setattr(product, key, value)
    return static_changed or dynamic_changed


async def _flush(
    tenant_id: uuid.UUID,
    job_id: uuid.UUID,
    source_id: uuid.UUID,
    batch: list[ParsedRow],
    progress: Progress,
    *,
    sync: bool,
) -> None:
    async with tenant_session(tenant_id) as session:
        existing, ambiguous = await _existing(session, batch)
        for row in batch:
            if row.key in ambiguous:
                progress.unread.add(row.key)
                progress.error(
                    row.row,
                    f"товаров с названием «{row.name}» несколько — "
                    "добавьте в файл колонку с артикулом",
                    row.sheet,
                )
                continue
            product = existing.get(row.key)
            if product is None:
                product = Product(
                    id=uuid.uuid4(),
                    tenant_id=tenant_id,
                    source_id=source_id,
                    sku=row.sku,
                    name=row.name,
                    name_hash=row.name_hash,
                    description=row.description,
                    category=row.category,
                    attributes=row.attributes,
                    price=row.price,
                    stock=row.stock,
                    images=row.images,
                    content_hash=content_hash(
                        row.name, row.description, row.category, row.attributes
                    ),
                )
                session.add(product)
                progress.touched.add(product.id)
                emit(session, "product.created", product, {"job_id": str(job_id)})
                progress.stats.created += 1
                continue
            old_stock = product.stock
            progress.touched.add(product.id)
            if _apply(product, row, source_id, sync=sync):
                if old_stock == 0 and (product.stock or 0) > 0:
                    emit(session, "product.back_in_stock", product, {"stock": product.stock})
                progress.stats.updated += 1
            else:
                progress.stats.unchanged += 1
        await session.execute(
            update(IngestJob)
            .where(IngestJob.id == job_id)
            .values(
                rows_done=progress.rows_done,
                stats=asdict(progress.stats),
                errors=progress.errors,
            )
        )


async def _finish(tenant_id: uuid.UUID, job_id: uuid.UUID, status: str, progress: Progress) -> None:
    now = datetime.now(UTC)
    async with tenant_session(tenant_id) as session:
        job = await session.get_one(IngestJob, job_id)
        job.status = status
        job.finished_at = now
        job.rows_done = progress.rows_done
        job.stats = asdict(progress.stats)
        job.errors = progress.errors
        if status == "done":
            await session.execute(
                update(CatalogSource)
                .where(CatalogSource.id == job.source_id)
                .values(last_sync_at=now)
            )


def _keys(row: Row, index: dict[int, str]) -> set[tuple[str, str]]:
    """По чему узнать товар в строке, которую не удалось разобрать целиком."""
    raw = {target: row[i] for i, target in index.items() if target in ("sku", "name")}
    keys: set[tuple[str, str]] = set()
    try:
        if sku := sku_norm(clean_sku(raw.get("sku"))):
            keys.add(("sku", sku))
    except NormalizeError:
        pass
    if name := clean_text(raw.get("name")):
        keys.add(("name", name_hash(name[:500])))
    return keys


async def run_ingest(tenant_id: uuid.UUID, job_id: uuid.UUID, storage: Storage) -> Stats:
    return (await ingest(tenant_id, job_id, storage)).stats


async def ingest(
    tenant_id: uuid.UUID, job_id: uuid.UUID, storage: Storage, *, sync: bool = False
) -> Progress:
    max_rows = get_settings().catalog_max_rows
    async with tenant_session(tenant_id) as session:
        job = await session.get_one(IngestJob, job_id)
        source = await session.get_one(CatalogSource, job.source_id)
        mapping = dict(source.column_map)
        source_id, file_key, file_type = source.id, job.file_key, job.file_type
        job.status, job.started_at, job.finished_at = "running", datetime.now(UTC), None
        job.rows_done, job.stats, job.errors = 0, {}, []

    progress = Progress()
    log.info("catalog.ingest.start", tenant_id=str(tenant_id), job_id=str(job_id))
    try:
        if not file_key or not file_type:
            raise NormalizeError("у задачи нет файла")
        table = open_table(await storage.get(file_key), file_type)
        index = build_index(table.headers, mapping)
        async with tenant_session(tenant_id) as session:
            await session.execute(
                update(IngestJob).where(IngestJob.id == job_id).values(rows_total=table.total_rows)
            )

        seen: dict[tuple[str, str], str] = {}
        batch: list[ParsedRow] = []
        try:
            for number, row in table.rows:
                if is_empty(row):
                    progress.stats.skipped_empty += 1
                    continue
                if progress.rows_done >= max_rows:
                    progress.truncated = True
                    progress.error(
                        number,
                        f"в файле больше {max_rows} товаров — эта и следующие строки "
                        "не загружены; разделите файл на части",
                        table.sheet,
                    )
                    break
                progress.rows_done += 1
                if _is_repeated_header(row, index, table.headers):
                    progress.error(number, "повтор строки заголовка пропущен", table.sheet)
                    continue
                try:
                    parsed = parse_row(number, row, index)
                except NormalizeError as exc:
                    progress.unread |= _keys(row, index)
                    progress.error(number, str(exc), table.sheet)
                    continue
                if parsed.key in seen:
                    what = (
                        f"артикула «{parsed.sku}»"
                        if parsed.sku_norm
                        else f"названия «{parsed.name}»"
                    )
                    progress.error(
                        number,
                        f"повтор {what}: такой товар уже есть в {seen[parsed.key]} — "
                        "строка пропущена; удалите повтор или исправьте артикул",
                        table.sheet,
                    )
                    continue
                parsed.sheet = table.sheet
                seen[parsed.key] = (
                    f"строке {number} листа «{table.sheet}»" if table.sheet else f"строке {number}"
                )
                batch.append(parsed)
                if len(batch) >= BATCH_SIZE:
                    await _flush(tenant_id, job_id, source_id, batch, progress, sync=sync)
                    batch = []
        finally:
            close = getattr(table.rows, "close", None)
            if callable(close):
                close()
        if progress.rows_done == 0 and progress.stats.errors == 0:
            raise NormalizeError("в файле нет строк с товарами")
        await _flush(tenant_id, job_id, source_id, batch, progress, sync=sync)
    except Exception as exc:
        log.exception("catalog.ingest.failed", job_id=str(job_id))
        progress.error(None, failure_reason(exc))
        progress.failed = True
        await _finish(tenant_id, job_id, "failed", progress)
        return progress

    await _finish(tenant_id, job_id, "done", progress)
    log.info("catalog.ingest.done", job_id=str(job_id), **asdict(progress.stats))
    return progress
