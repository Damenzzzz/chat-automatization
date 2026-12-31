import copy
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.catalog.ingest import run_ingest
from app.core.storage import MemoryStorage
from tests.conftest import RecordingQueue
from tests.files import DIRTY_CATALOG, XLSX, xlsx_bytes

MAPPING = {
    "Артикул": "sku",
    "Наименование": "name",
    "Цена, тг": "price",
    "Остаток": "stock",
    "Категория": "category",
    "Описание": "description",
    "Фото": "image_url",
    "Цвет": "attributes.цвет",
}


async def _import(
    client: AsyncClient,
    queue: RecordingQueue,
    storage: MemoryStorage,
    rows: list[list[Any]],
    source_id: str | None = None,
    mapping: dict[str, str] | None = None,
) -> tuple[str, str, dict[str, Any]]:
    upload = await client.post(
        "/catalog/uploads",
        files={"file": ("price.xlsx", xlsx_bytes(rows), XLSX)},
        data={"source_id": source_id} if source_id else {},
    )
    job_id, source_id = upload.json()["id"], upload.json()["source_id"]
    confirm = await client.post(
        f"/catalog/uploads/{job_id}/confirm", json={"mapping": mapping or MAPPING}
    )
    assert confirm.status_code == 202, confirm.text

    function, (tenant_id, queued_job) = queue.jobs[-1]
    assert function == "ingest_catalog" and queued_job == job_id
    stats = await run_ingest(uuid.UUID(str(tenant_id)), uuid.UUID(job_id), storage)
    return job_id, source_id, vars(stats)


async def _products(engine: AsyncEngine, tenant_id: uuid.UUID) -> dict[str, Any]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT coalesce(sku_norm, name) AS key, * FROM products "
                "WHERE tenant_id = :t ORDER BY key"
            ),
            {"t": tenant_id},
        )
        return {r.key: r for r in rows}


async def test_import_updates_matching_manual_product_and_keeps_others(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
) -> None:
    matched = await client.post("/products", json={"name": "Пионы", "sku": "pn-001"})
    kept = await client.post("/products", json={"name": "Упаковка", "sku": "box-1"})
    assert matched.status_code == kept.status_code == 201

    rows: list[list[Any]] = [
        list(MAPPING),
        ["PN 001", "Пионы из файла", 3000],
    ]
    _, source_id, stats = await _import(client, queue, storage, rows)
    assert (stats["created"], stats["updated"]) == (0, 1)
    _, _, repeated = await _import(client, queue, storage, rows, source_id)
    assert (repeated["created"], repeated["updated"], repeated["unchanged"]) == (0, 0, 1)

    catalog = (await client.get("/products")).json()
    assert catalog["total"] == 2
    by_id = {item["id"]: item for item in catalog["items"]}
    assert by_id[matched.json()["id"]]["name"] == "Пионы из файла"
    assert by_id[matched.json()["id"]]["price"] == 3000
    assert by_id[kept.json()["id"]] == kept.json()


async def test_dirty_xlsx_import(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    job_id, source_id, stats = await _import(client, queue, storage, DIRTY_CATALOG)

    assert stats == {"created": 4, "updated": 0, "unchanged": 0, "skipped_empty": 1, "errors": 4}
    products = await _products(owner_engine, owner)
    assert set(products) == {"PN001", "PN002", "RS101", "Открытка"}

    pion = products["PN001"]
    assert (pion.price, pion.stock, pion.description) == (32000, 6, "Розовые пионы")
    assert pion.attributes == {"цвет": "розовый"} and pion.images == ["https://img/1.jpg"]
    assert pion.embedding_stale is True and len(pion.content_hash) == 64
    assert (products["PN002"].price, products["PN002"].stock) == (52000, 3)
    assert len(products["RS101"].images) == 2
    card = products["Открытка"]
    assert (card.sku, card.price, card.stock, card.name_hash is not None) == (None, 1500, 0, True)

    async with owner_engine.connect() as conn:
        job = (
            await conn.execute(text("SELECT * FROM ingest_jobs WHERE id = :id"), {"id": job_id})
        ).one()
        column_map = await conn.scalar(
            text("SELECT column_map FROM catalog_sources WHERE id = :id"), {"id": source_id}
        )
    assert (job.status, job.rows_done, job.rows_total) == ("done", 8, 9)
    assert {e["row"]: e["reason"] for e in job.errors} == {
        6: "повтор артикула «PN-001»: такой товар уже есть в строке 2 — строка пропущена; "
        "удалите повтор или исправьте артикул",
        7: "цена «договорная» не похожа на число — укажите цену цифрами, например 12990",
        9: "нет названия товара — заполните колонку с названием",
        10: "остаток «-2» меньше нуля — укажите 0, если товара нет",
    }
    assert column_map == MAPPING


async def test_reimport_same_file_changes_nothing(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    _, source_id, _ = await _import(client, queue, storage, DIRTY_CATALOG)
    before = await _products(owner_engine, owner)

    _, _, stats = await _import(client, queue, storage, DIRTY_CATALOG, source_id)

    assert stats["created"] == 0 and stats["updated"] == 0 and stats["unchanged"] == 4
    after = await _products(owner_engine, owner)
    assert {k: r.updated_at for k, r in after.items()} == {
        k: r.updated_at for k, r in before.items()
    }


FULL_ROW = ["PN-1", "Пионы", 3000, 5, "Букеты", "Свежие", "https://x.kz/1.jpg", "белый"]
PRICE_ONLY = {"Артикул": "sku", "Наименование": "name", "Цена, тг": "price"}


async def test_file_without_columns_keeps_what_the_shop_already_filled(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    await _import(client, queue, storage, [list(MAPPING), FULL_ROW])
    before = (await _products(owner_engine, owner))["PN1"]

    rows: list[list[Any]] = [list(PRICE_ONLY), ["PN-1", "Пионы", 3500]]
    _, _, stats = await _import(client, queue, storage, rows, mapping=PRICE_ONLY)

    after = (await _products(owner_engine, owner))["PN1"]
    assert stats["updated"] == 1
    assert after.price == 3500
    for field in ("stock", "category", "description", "images", "attributes", "content_hash"):
        assert getattr(after, field) == getattr(before, field), field


async def test_empty_cell_in_a_present_column_still_clears_the_value(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    await _import(client, queue, storage, [list(MAPPING), FULL_ROW])
    cleared = ["PN-1", "Пионы", 3000, None, None, None, None, None]
    await _import(client, queue, storage, [list(MAPPING), cleared])

    product = (await _products(owner_engine, owner))["PN1"]
    assert product.stock is None and product.category is None and product.description is None
    assert product.images == [] and product.attributes == {}


async def test_price_list_by_name_updates_product_with_sku(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    twins = [["PN-1", "Пионы", 3000], ["RS-1", "Розы", 900], ["RS-2", "Розы", 1200]]
    await _import(client, queue, storage, [list(PRICE_ONLY), *twins], mapping=PRICE_ONLY)

    by_name = {"Название": "name", "Цена": "price"}
    rows: list[list[Any]] = [list(by_name), ["Пионы", 3500], ["Розы", 1000]]
    job_id, _, stats = await _import(client, queue, storage, rows, mapping=by_name)

    products = await _products(owner_engine, owner)
    assert len(products) == 3
    assert (products["PN1"].price, products["PN1"].sku) == (3500, "PN-1")
    assert (products["RS1"].price, products["RS2"].price) == (900, 1200)
    assert (stats["created"], stats["updated"], stats["errors"]) == (0, 1, 1)
    job = (await client.get(f"/ingest-jobs/{job_id}")).json()
    assert "добавьте в файл колонку с артикулом" in job["errors"][0]["reason"]


async def test_price_change_keeps_embedding_fresh(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    _, source_id, _ = await _import(client, queue, storage, DIRTY_CATALOG)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE products SET embedding_stale = false WHERE tenant_id = :t"), {"t": owner}
        )

    rows = copy.deepcopy(DIRTY_CATALOG)
    rows[1][2], rows[1][3] = "35 000 тг", "2"
    rows[4][5] = "Розы Freedom 70 см"
    _, _, stats = await _import(client, queue, storage, rows, source_id)

    assert stats["updated"] == 2 and stats["unchanged"] == 2
    products = await _products(owner_engine, owner)
    assert (products["PN001"].price, products["PN001"].stock) == (35000, 2)
    assert products["PN001"].embedding_stale is False
    assert products["RS101"].embedding_stale is True
    assert products["PN002"].embedding_stale is False


@pytest.mark.parametrize(
    ("mapping", "problem"),
    [
        ({"Артикул": "sku"}, "нужна колонка с названием товара (name)"),
        ({"Наименование": "name", "Цвет": "colour"}, "неизвестное поле «colour»"),
        ({"Наименование": "name", "Описание": "name"}, "поле name назначено нескольким колонкам"),
        ({"Наименование": "name", "Нет такой": "sku"}, "нет колонки «Нет такой»"),
    ],
)
async def test_confirm_validates_mapping(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    mapping: dict[str, str],
    problem: str,
) -> None:
    upload = await client.post(
        "/catalog/uploads", files={"file": ("p.xlsx", xlsx_bytes(DIRTY_CATALOG), XLSX)}
    )
    response = await client.post(
        f"/catalog/uploads/{upload.json()['id']}/confirm", json={"mapping": mapping}
    )
    assert response.status_code == 422
    assert problem in response.json()["detail"]
    assert queue.jobs == []
