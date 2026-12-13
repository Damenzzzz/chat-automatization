import io
import time
import uuid
import zipfile
from collections.abc import Mapping
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.catalog.ingest import run_ingest
from app.catalog.mapping import heuristic_mapping
from app.catalog.normalize import NormalizeError, parse_price, parse_stock, sku_norm
from app.catalog.reader import FileFormatError, open_table, preview
from app.core.storage import MemoryStorage
from tests.conftest import RecordingQueue
from tests.files import XLSX, xlsx_bytes


def _multisheet(sheets: list[tuple[str, list[list[Any]]]]) -> bytes:
    wb = Workbook()
    first = wb.active
    assert first is not None
    wb.remove(first)
    for title, rows in sheets:
        ws = wb.create_sheet(title=title)
        for row in rows:
            ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _merged_xlsx(
    rows: list[list[Any]],
    *,
    merges: list[str] | None = None,
    number_formats: dict[str, str] | None = None,
) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    for row in rows:
        ws.append(row)
    for ref in merges or []:
        ws.merge_cells(ref)
    for coord, fmt in (number_formats or {}).items():
        ws[coord].number_format = fmt
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def _run_upload(
    client: AsyncClient,
    queue: RecordingQueue,
    storage: MemoryStorage,
    filename: str,
    data: bytes,
    content_type: str,
    mapping: Mapping[str, str | None],
    *,
    source_id: str | None = None,
) -> tuple[str, str, dict[str, Any]]:
    upload = await client.post(
        "/catalog/uploads",
        files={"file": (filename, data, content_type)},
        data={"source_id": source_id} if source_id else {},
    )
    assert upload.status_code == 201, upload.text
    job_id = upload.json()["id"]
    resolved_source_id = upload.json()["source_id"]
    confirm = await client.post(f"/catalog/uploads/{job_id}/confirm", json={"mapping": mapping})
    assert confirm.status_code == 202, confirm.text
    _, (tenant_id, queued_job) = queue.jobs[-1]
    assert queued_job == job_id
    stats = await run_ingest(uuid.UUID(str(tenant_id)), uuid.UUID(job_id), storage)
    return job_id, resolved_source_id, vars(stats)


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


def test_price_formats_and_ambiguous_rejects() -> None:
    expected = {
        "1.500": 1500,
        "1,500": 1500,
        "1.5": 2,
        "1,5": 2,
        "12.990": 12990,
        "1.000.000": 1000000,
        "1,000,000.00": 1000000,
        "1 000,5": 1001,
        "1'000": 1000,
        "12.99": 13,
        "12,9": 13,
        "1.234,56": 1235,
        "1,234.56": 1235,
        "10.000 ₸": 10000,
        "5000.0": 5000,
        "5 000.00 тг": 5000,
        "5000,": 5000,
    }
    for raw, value in expected.items():
        assert parse_price(raw) == value

    for bad in ("1.5 млн", "12к", "12 тыс", "1/2", "5000-6000", "5000₸/шт", "≈5000", "5000 шт."):
        with pytest.raises(NormalizeError):
            parse_price(bad)


def test_stock_formats_and_ambiguous_rejects() -> None:
    assert parse_stock("10 шт.") == 10
    assert parse_stock(">10") is None
    assert parse_stock("10+") is None
    assert parse_stock("0 шт") == 0
    assert parse_stock("-") == 0
    assert parse_stock("—") == 0
    assert parse_stock("под заказ") is None

    for bad in ("<5", "1-2", "мало", "много", "заканчивается", "есть 5", "5/10", "1 000"):
        with pytest.raises(NormalizeError):
            parse_stock(bad)


def test_mapping_retail_discount_and_warehouses() -> None:
    retail = {
        c.column: c.field
        for c in heuristic_mapping(["Название", "Цена опт", "Цена розница"], []).columns
    }
    assert retail["Цена розница"] == "price"

    discount = {
        c.column: c.field
        for c in heuristic_mapping(["Название", "Старая цена", "Цена со скидкой"], []).columns
    }
    assert discount["Цена со скидкой"] == "price"

    warehouses = {
        c.column: c.field
        for c in heuristic_mapping(["Товар", "Цена", "Склад Алматы", "Склад Астана"], []).columns
    }
    assert warehouses["Склад Алматы"] == "stock"
    assert warehouses["Склад Астана"] == "attributes.склад астана"


def test_reader_zero_pad_without_merges_vertical_price_and_resilience() -> None:
    zero_pad_only = _merged_xlsx(
        [["Артикул", "Наименование", "Цена"], [123, "Пион", 5000]],
        number_formats={"A2": "00000"},
    )
    _, zp_rows = preview(zero_pad_only, "xlsx")
    assert zp_rows[0][0] == "00123"

    merged_price = _merged_xlsx(
        [
            ["Наименование", "Цена"],
            ["Пион розовый", 5000],
            ["Пион белый", None],
        ],
        merges=["B2:B3"],
    )
    _, mp_rows = preview(merged_price, "xlsx")
    assert mp_rows == [["Пион розовый", 5000], ["Пион белый", 5000]]

    t0 = time.perf_counter()
    with pytest.raises(FileFormatError, match="no_header"):
        preview(b"\n" * 1_000_000, "csv")
    assert time.perf_counter() - t0 < 5.0

    with pytest.raises(FileFormatError, match="bad_csv"):
        preview(b"a" * (20 * 1024 * 1024), "csv")


async def test_ingest_safe_summary_skus_and_smaller_reupload(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    mapping = {"Артикул": "sku", "Наименование": "name", "Цена": "price", "Остаток": "stock"}
    initial = xlsx_bytes(
        [
            ["Артикул", "Наименование", "Цена", "Остаток"],
            [None, "Всего хорошего — открытка", "1500", "5"],
            ["ab - 12 3", "Пион розовый", "5000", "3"],
            ["00123", "Тюльпан белый", "2000", "4"],
            ["А-1", "Роза кириллица", "3000", "2"],
            ["A-1", "Роза латиница", "3100", "2"],
        ]
    )
    _, source_id, stats1 = await _run_upload(
        client, queue, storage, "v1.xlsx", initial, XLSX, mapping
    )
    assert stats1["created"] == 5 and stats1["errors"] == 0

    reupload = xlsx_bytes(
        [
            ["Артикул", "Наименование", "Цена", "Остаток"],
            ["AB123", "Пион розовый", "5500", "1"],
            ["123", "Тюльпан белый без нулей", "2100", "4"],
        ]
    )
    _, _, stats2 = await _run_upload(
        client, queue, storage, "v2.xlsx", reupload, XLSX, mapping, source_id=source_id
    )
    assert stats2["updated"] == 1 and stats2["created"] == 1 and stats2["errors"] == 0

    products = await _products(owner_engine, owner)
    assert "Всего хорошего — открытка" in products
    assert products["AB123"].price == 5500 and products["AB123"].stock == 1
    assert {"00123", "123", "А1", "A1"} <= set(products)
    assert products["А1"].is_active is True


@pytest.mark.xfail(
    strict=True,
    reason="normalize._to_decimal: '0,500'/'0.500' трактуются как тысячные -> 500 вместо <=1",
)
@pytest.mark.parametrize("raw", ["0,500", "0.500"])
def test_xfail_price_leading_zero_three_digits(raw: str) -> None:
    price = parse_price(raw)
    assert price is not None and price <= 1


@pytest.mark.xfail(
    strict=True,
    reason="normalize._to_decimal: после пробела тысяч '.000' трактуется как тысячи -> 1500000",
)
def test_xfail_price_space_thousands_with_three_decimals() -> None:
    assert parse_price("1 500.000") == 1500


@pytest.mark.xfail(
    strict=True,
    reason="normalize._to_decimal: склеивает две цены через пробел/перенос в 50006000",
)
@pytest.mark.parametrize("raw", ["5000 6000", "5000\n6000"])
def test_xfail_price_multiple_numbers_concatenated(raw: str) -> None:
    with pytest.raises(NormalizeError):
        parse_price(raw)


@pytest.mark.xfail(
    strict=True,
    reason="normalize.CURRENCY: вырезает 'т.' и превращает '15 т.' в 15 (риск путаницы с тыс.)",
)
def test_xfail_price_t_dot_abbreviation_ambiguous() -> None:
    with pytest.raises(NormalizeError):
        parse_price("15 т.")


@pytest.mark.xfail(
    strict=True,
    reason="normalize.parse_stock: '[.,]0+' съедает разделитель тысяч и даёт 1 вместо 1000",
)
@pytest.mark.parametrize("raw", ["1,000", "1.000"])
def test_xfail_stock_thousands_parsed_as_one(raw: str) -> None:
    assert parse_stock(raw) == 1000


@pytest.mark.xfail(
    strict=True,
    reason=(
        "reader._find_header_index: на 2-строчной шапке выбирает строку 1 и цену Опт вместо Розница"
    ),
)
def test_xfail_two_row_merged_header_picks_wholesale() -> None:
    data = _merged_xlsx(
        [
            ["Артикул", "Наименование", "Цена", None, "Остаток", None],
            [None, None, "Опт", "Розница", "Алматы", "Астана"],
            ["A-1", "Пион", 3000, 5000, 2, 10],
        ],
        merges=["A1:A2", "B1:B2", "C1:D1", "E1:F1"],
    )
    headers, rows = preview(data, "xlsx")
    assert "Розница" in headers
    assert rows[-1][headers.index("Розница")] == 5000


@pytest.mark.xfail(
    strict=True,
    reason="reader._find_header_index: строка данных со словами-синонимами перехватывает шапку",
)
def test_xfail_data_row_hijacks_header() -> None:
    data = xlsx_bytes(
        [
            ["Наименование", "Цена", "Цвет"],
            ["Товар дня: Роза", "Цена по акции 3000", "Описание: свежая"],
            ["Пион", "5000", "розовый"],
        ]
    )
    headers, rows = preview(data, "xlsx")
    assert headers == ["Наименование", "Цена", "Цвет"]
    assert len(rows) == 2


@pytest.mark.xfail(
    strict=True,
    reason="reader._buffer_header: при баннере >30 строк 1-я строка баннера принимается за шапку",
)
def test_xfail_banner_over_30_rows_accepted_as_header() -> None:
    banner = [[f"Реквизиты {i}", f"Инфо {i}"] for i in range(1, 32)]
    data = xlsx_bytes(
        [
            *banner,
            ["Артикул", "Наименование", "Цена", "Остаток"],
            ["A-1", "Пион", 5000, 3],
        ]
    )
    headers, _ = preview(data, "xlsx")
    assert headers == ["Артикул", "Наименование", "Цена", "Остаток"]


@pytest.mark.xfail(
    strict=True,
    reason="reader._open_xlsx_table: склеивает лист 'Архив' с той же шапкой в активный каталог",
)
def test_xfail_archive_sheet_same_headers_merged() -> None:
    data = _multisheet(
        [
            ("Прайс", [["Артикул", "Наименование", "Цена"], ["A-1", "Пион", 5000]]),
            ("Архив", [["Артикул", "Наименование", "Цена"], ["A-OLD", "Архив", 1000]]),
        ]
    )
    rows = [r for _, r in open_table(data, "xlsx").rows]
    assert rows == [["A-1", "Пион", 5000]]


@pytest.mark.xfail(
    strict=True,
    reason="reader._open_xlsx_table: лист 'Архив' с лишней колонкой побеждает актуальный прайс",
)
def test_xfail_archive_sheet_extra_col_overrides_primary() -> None:
    data = _multisheet(
        [
            ("Прайс", [["Артикул", "Наименование", "Цена"], ["A-1", "Пион", 5000]]),
            (
                "Архив",
                [["Артикул", "Наименование", "Цена", "Причина"], ["A-1", "Пион", 3000, "старое"]],
            ),
        ]
    )
    _, rows = preview(data, "xlsx")
    assert rows[0][2] == 5000


@pytest.mark.xfail(
    strict=True,
    reason=(
        "mapping._guess + enforce_unique: 'Цена оптовая' равна 'Цена розничная' (0.7) и побеждает"
    ),
)
def test_xfail_mapping_wholesale_beats_retail() -> None:
    proposal = heuristic_mapping(["Наименование", "Цена оптовая", "Цена розничная"], [])
    fields = {c.column: c.field for c in proposal.columns}
    assert fields["Цена розничная"] == "price"


@pytest.mark.xfail(
    strict=True,
    reason=(
        "mapping._guess: префикс 'тауар' перехватывает 'Тауар бағасы/қалдығы/сипаттамасы' в name"
    ),
)
def test_xfail_mapping_kazakh_tauar_prefix_loses_price_and_stock() -> None:
    headers = ["Атауы", "Тауар бағасы", "Тауар қалдығы", "Тауар сипаттамасы"]
    fields = {c.column: c.field for c in heuristic_mapping(headers, []).columns}
    assert fields["Тауар бағасы"] == "price"
    assert fields["Тауар қалдығы"] == "stock"
    assert fields["Тауар сипаттамасы"] == "description"


@pytest.mark.xfail(
    strict=True,
    reason="reader._inspect_xlsx_xml: нет лимита распаковки zip-бомбы (55 КБ -> 50 МБ XML)",
)
def test_xfail_xlsx_zip_bomb_accepted() -> None:
    base = xlsx_bytes([["Наименование", "Цена"], ["Пион", 5000]])
    bomb = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(base), "r") as zin,
        zipfile.ZipFile(bomb, "w", compression=zipfile.ZIP_DEFLATED) as zout,
    ):
        for item in zin.infolist():
            content = zin.read(item.filename)
            if item.filename == "xl/worksheets/sheet1.xml":
                content += b" " * (50 * 1024 * 1024)
            zout.writestr(item, content)
    with pytest.raises(FileFormatError, match="bad_xlsx"):
        preview(bomb.getvalue(), "xlsx")


@pytest.mark.xfail(
    strict=True,
    reason="normalize.sku_norm: длинное тире '—' не сбрасывается в None и даёт ложный дубль SKU",
)
async def test_xfail_em_dash_sku_causes_duplicate_errors(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
) -> None:
    assert sku_norm("—") is None
    data = xlsx_bytes(
        [
            ["Артикул", "Наименование", "Цена", "Остаток"],
            ["—", "Пион", "5000", "3"],
            ["—", "Тюльпан", "3000", "5"],
        ]
    )
    _, _, stats = await _run_upload(
        client,
        queue,
        storage,
        "emdash.xlsx",
        data,
        XLSX,
        {"Артикул": "sku", "Наименование": "name", "Цена": "price", "Остаток": "stock"},
    )
    assert stats["created"] == 2 and stats["errors"] == 0


@pytest.mark.xfail(
    strict=True,
    reason="ingest.SUMMARY_ROW: отсеивает товар 'Итого: набор' и пропускает итог 'Всего 15'",
)
async def test_xfail_summary_row_false_positive_and_negative(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    data = xlsx_bytes(
        [
            ["Артикул", "Наименование", "Цена", "Остаток"],
            [None, "Итого: набор", "5000", "3"],
            [None, "Всего 15", "50000", "15"],
        ]
    )
    _, _, stats = await _run_upload(
        client,
        queue,
        storage,
        "summary.xlsx",
        data,
        XLSX,
        {"Артикул": "sku", "Наименование": "name", "Цена": "price", "Остаток": "stock"},
    )
    products = await _products(owner_engine, owner)
    assert stats["created"] == 1 and stats["errors"] == 1
    assert set(products) == {"Итого: набор"}
