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
from app.catalog.reader import FileFormatError, is_zip_bomb, open_table, preview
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


@pytest.mark.parametrize("raw", ["0,500", "0.500"])
def test_price_leading_zero_three_digits(raw: str) -> None:
    price = parse_price(raw)
    assert price is not None and price <= 1


def test_price_space_thousands_with_three_decimals() -> None:
    assert parse_price("1 500.000") == 1500


@pytest.mark.parametrize("raw", ["5000 6000", "5000\n6000", "500\n600"])
def test_price_multiple_numbers_rejected(raw: str) -> None:
    with pytest.raises(NormalizeError):
        parse_price(raw)


def test_price_t_dot_abbreviation_ambiguous() -> None:
    for bad in ("15 т.", "15 т", "999 т."):
        with pytest.raises(NormalizeError):
            parse_price(bad)
    assert parse_price("1500 т.") == 1500
    assert parse_price("1500 т") == 1500
    assert parse_price("1 000 т.") == 1000


@pytest.mark.parametrize(("raw", "expected"), [("1,000", 1), ("1.000", 1), ("5,000", 5)])
def test_stock_1c_trailing_zeros_parsed_as_integer(raw: str, expected: int) -> None:
    assert parse_stock(raw) == expected


def test_stock_1c_nonzero_fractional_rejected() -> None:
    with pytest.raises(NormalizeError):
        parse_stock("12,500")


def test_two_row_merged_header_combines_and_picks_retail() -> None:
    data = _merged_xlsx(
        [
            ["Артикул", "Наименование", "Цена", None, "Остаток", None],
            [None, None, "Опт", "Розница", "Алматы", "Астана"],
            ["A-1", "Пион", 3000, 5000, 2, 10],
        ],
        merges=["A1:A2", "B1:B2", "C1:D1", "E1:F1"],
    )
    headers, rows = preview(data, "xlsx")
    assert headers == [
        "Артикул",
        "Наименование",
        "Цена Опт",
        "Цена Розница",
        "Остаток Алматы",
        "Остаток Астана",
    ]
    assert rows == [["A-1", "Пион", 3000, 5000, 2, 10]]
    fields = {c.column: c.field for c in heuristic_mapping(headers, rows).columns}
    assert fields["Цена Розница"] == "price"
    assert fields["Цена Опт"] == "attributes.цена опт"
    assert fields["Остаток Алматы"] == "stock"


def test_data_row_does_not_hijack_header() -> None:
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


def test_header_found_below_banner_over_30_rows() -> None:
    banner = [[f"Реквизиты {i}", f"Инфо {i}"] for i in range(1, 32)]
    data = xlsx_bytes(
        [
            *banner,
            ["Артикул", "Наименование", "Цена", "Остаток"],
            ["A-1", "Пион", 5000, 3],
        ]
    )
    headers, rows = preview(data, "xlsx")
    assert headers == ["Артикул", "Наименование", "Цена", "Остаток"]
    assert rows == [["A-1", "Пион", 5000, 3]]


def test_unknown_headers_stay_for_manual_mapping() -> None:
    body = [[f"X-{i}", f"Позиция {i}", 100 + i] for i in range(40)]
    data = xlsx_bytes([["Код 1С", "Что продаём", "Почём"], *body])
    headers, rows = preview(data, "xlsx")
    assert headers == ["Код 1С", "Что продаём", "Почём"]
    assert rows[0] == ["X-0", "Позиция 0", 100]


def test_single_column_without_known_header_raises_no_header() -> None:
    data = xlsx_bytes([["Реквизиты"], ["Пион"], ["Роза"]])
    with pytest.raises(FileFormatError, match="no_header"):
        preview(data, "xlsx")


def test_only_archive_named_sheet_is_read() -> None:
    data = _multisheet([("Копия", [["Наименование", "Цена"], ["Пион", 5000]])])
    rows = [r for _, r in open_table(data, "xlsx").rows]
    assert rows == [["Пион", 5000]]


@pytest.mark.parametrize(
    ("unpacked_mb", "packed_mb", "bomb"),
    [(19, 0.01, False), (150, 15, False), (50, 0.06, True), (401, 20, True)],
)
def test_zip_bomb_rule(unpacked_mb: float, packed_mb: float, bomb: bool) -> None:
    mb = 1024 * 1024
    assert is_zip_bomb(int(unpacked_mb * mb), int(packed_mb * mb)) is bomb


def test_archive_sheet_same_headers_not_merged() -> None:
    data = _multisheet(
        [
            ("Прайс", [["Артикул", "Наименование", "Цена"], ["A-1", "Пион", 5000]]),
            ("Архив", [["Артикул", "Наименование", "Цена"], ["A-OLD", "Архив", 1000]]),
        ]
    )
    rows = [r for _, r in open_table(data, "xlsx").rows]
    assert rows == [["A-1", "Пион", 5000]]


def test_archive_sheet_extra_col_ignored() -> None:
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

    wb = Workbook()
    ws_hidden = wb.active
    assert ws_hidden is not None
    ws_hidden.title = "Скрытый"
    ws_hidden.sheet_state = "hidden"
    ws_hidden.append(["Артикул", "Наименование", "Цена", "Причина"])
    ws_hidden.append(["A-1", "Пион", 2000, "скрыт"])
    ws_main = wb.create_sheet("Каталог")
    ws_main.append(["Артикул", "Наименование", "Цена"])
    ws_main.append(["A-1", "Пион", 5000])
    buf = io.BytesIO()
    wb.save(buf)
    _, main_rows = preview(buf.getvalue(), "xlsx")
    assert main_rows == [["A-1", "Пион", 5000]]


def test_mapping_retail_beats_wholesale() -> None:
    proposal = heuristic_mapping(["Наименование", "Цена оптовая", "Цена розничная"], [])
    fields = {c.column: c.field for c in proposal.columns}
    assert fields["Цена розничная"] == "price"
    assert fields["Цена оптовая"] == "attributes.цена оптовая"

    purchase = heuristic_mapping(["Наименование", "Цена закупа", "Цена"], [])
    p_fields = {c.column: c.field for c in purchase.columns}
    assert p_fields["Цена"] == "price"
    assert p_fields["Цена закупа"] == "attributes.цена закупа"


def test_mapping_kazakh_tauar_prefix_maps_attributes() -> None:
    headers = ["Атауы", "Тауар бағасы", "Тауар қалдығы", "Тауар сипаттамасы"]
    fields = {c.column: c.field for c in heuristic_mapping(headers, []).columns}
    assert fields["Атауы"] == "name"
    assert fields["Тауар бағасы"] == "price"
    assert fields["Тауар қалдығы"] == "stock"
    assert fields["Тауар сипаттамасы"] == "description"


def test_xlsx_zip_bomb_rejected() -> None:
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


async def test_dash_only_sku_normalized_to_none(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
) -> None:
    for dash in ("—", "–", "-"):
        assert sku_norm(dash) is None
    data = xlsx_bytes(
        [
            ["Артикул", "Наименование", "Цена", "Остаток"],
            ["—", "Пион", "5000", "3"],
            ["–", "Тюльпан", "3000", "5"],
            ["-", "Роза", "4000", "2"],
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
    assert stats["created"] == 3 and stats["errors"] == 0


async def test_summary_row_distinguishes_products_and_totals(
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
            [None, "Итого", "50000", "15"],
            [None, "Итого: 12 500", "12500", "5"],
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
    assert stats["created"] == 1 and stats["errors"] == 3
    assert set(products) == {"Итого: набор"}
