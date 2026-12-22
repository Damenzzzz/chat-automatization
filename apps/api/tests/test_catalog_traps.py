import io
import time
import tracemalloc
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.catalog.ingest import build_index, parse_row, run_ingest
from app.catalog.mapping import heuristic_mapping
from app.catalog.normalize import NormalizeError, clean_sku, parse_price, parse_stock, sku_norm
from app.catalog.reader import FileFormatError, open_table, preview
from app.core.storage import MemoryStorage
from tests.conftest import RecordingQueue
from tests.files import XLSX, csv_bytes, xlsx_bytes

STANDARD_MAPPING = {
    "Артикул": "sku",
    "Наименование": "name",
    "Цена": "price",
    "Остаток": "stock",
    "Категория": "category",
    "Описание": "description",
}


def make_multisheet_xlsx(sheets: list[tuple[str, list[list[Any]]]]) -> bytes:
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


def make_complex_xlsx(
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


async def _ingest_file(
    client: AsyncClient,
    queue: RecordingQueue,
    storage: MemoryStorage,
    filename: str,
    data: bytes,
    content_type: str,
    mapping: dict[str, str | None],
) -> tuple[str, dict[str, Any]]:
    upload = await client.post("/catalog/uploads", files={"file": (filename, data, content_type)})
    assert upload.status_code == 201, upload.text
    job_id = upload.json()["id"]
    confirm = await client.post(f"/catalog/uploads/{job_id}/confirm", json={"mapping": mapping})
    assert confirm.status_code == 202, confirm.text
    _, (tenant_id, queued_job) = queue.jobs[-1]
    assert queued_job == job_id
    stats = await run_ingest(uuid.UUID(str(tenant_id)), uuid.UUID(job_id), storage)
    return job_id, vars(stats)


async def _products_by_key(engine: AsyncEngine, tenant_id: uuid.UUID) -> dict[str, Any]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT coalesce(sku_norm, name) AS key, * FROM products "
                "WHERE tenant_id = :t ORDER BY key"
            ),
            {"t": tenant_id},
        )
        return {r.key: r for r in rows}


def test_csv_encodings_delimiters_quotes_and_newlines() -> None:
    cp1251 = csv_bytes(
        [
            ["Наименование", "Цена", "Описание"],
            ['Роза "Аваланш"\n70 см', "12 990 тг", "Свежие\nрозы; доставка"],
        ],
        delimiter=";",
        encoding="cp1251",
    )
    h1, r1 = preview(cp1251, "csv")
    assert h1 == ["Наименование", "Цена", "Описание"]
    assert r1 == [['Роза "Аваланш"\n70 см', "12 990 тг", "Свежие\nрозы; доставка"]]

    utf8_bom = csv_bytes(
        [["Атауы", "Бағасы"], ["Қызыл раушан", "12 990 ₸"]],
        delimiter=",",
        encoding="utf-8-sig",
    )
    h2, r2 = preview(utf8_bom, "csv")
    assert h2 == ["Атауы", "Бағасы"]
    assert r2 == [["Қызыл раушан", "12 990 ₸"]]

    tab_data = csv_bytes(
        [["Наименование", "Цена"], ["Пион", "5000"]],
        delimiter="\t",
        encoding="utf-8",
    )
    h3, r3 = preview(tab_data, "csv")
    assert h3 == ["Наименование", "Цена"]
    assert r3 == [["Пион", "5000"]]


def test_trap_prices_baseline() -> None:
    assert parse_price("12 990 ₸") == 12990
    assert parse_price("12 990,00") == 12990
    assert parse_price("12.990") == 12990
    assert parse_price("12,990.50") == 12991
    assert parse_price("5000 тг") == 5000
    assert parse_price("5000 теңге") == 5000
    assert parse_price("12.990 тг.") == 12990
    assert parse_price("0") == 0
    assert parse_price("") is None
    assert parse_price("12\u00a0990\u202f₸") == 12990
    assert parse_price("12\u200b990") == 12990

    for bad in (
        "от 5000",
        "договорная",
        "-500",
        "-12 990 ₸",
        float("nan"),
        float("inf"),
        "NaN",
        True,
        "999999999999999999999",
    ):
        with pytest.raises(NormalizeError):
            parse_price(bad)


def test_trap_stocks_baseline() -> None:
    assert parse_stock("в наличии") is None
    assert parse_stock("нет") == 0
    assert parse_stock(">10") is None
    assert parse_stock("10+") is None
    assert parse_stock("5 шт") == 5
    assert parse_stock("5 дана") == 5
    assert parse_stock("0") == 0
    assert parse_stock("") is None

    for bad in (5.5, 0.5, "5.5", "5,5 шт", "<5", float("nan"), True, "999999999999"):
        with pytest.raises(NormalizeError):
            parse_stock(bad)


def test_trap_kazakh_letters_and_headers_baseline() -> None:
    headers = ["Атауы", "Бағасы", "Саны", "Санаты", "Сипаттамасы", "Суреті", "Артикулы"]
    fields = {c.column: c.field for c in heuristic_mapping(headers, []).columns}
    assert fields == {
        "Атауы": "name",
        "Бағасы": "price",
        "Саны": "stock",
        "Санаты": "category",
        "Сипаттамасы": "description",
        "Суреті": "image_url",
        "Артикулы": "sku",
    }

    empty_col_proposal = heuristic_mapping(
        ["Атауы", "Колонка 2", "Бағасы"],
        [["Раушан", None, "5000"]],
    )
    assert {c.column: c.field for c in empty_col_proposal.columns} == {
        "Атауы": "name",
        "Колонка 2": None,
        "Бағасы": "price",
    }

    kk_name = "Әдемі ғимарат қалампыр ң өрік ұзын үлкен һәммә ірі"
    rows = [["Атауы", "Бағасы", "Саны"], [kk_name, "12 990 ₸", "5"]]
    h, r = preview(xlsx_bytes(rows), "xlsx")
    assert h == ["Атауы", "Бағасы", "Саны"]
    assert r[0][0] == kk_name


def test_trap_skus_and_long_csv_baseline() -> None:
    assert clean_sku("00123") == "00123"
    assert clean_sku(12345) == "12345"
    assert clean_sku(12345.0) == "12345"
    assert sku_norm("00123") == "00123"
    with pytest.raises(NormalizeError, match="научной записи"):
        clean_sku("1.23E+5")

    # Очень длинное описание в CSV (> 128 КБ) теперь читается без ошибки:
    long_desc = "а" * 150_000
    big_csv = f"Наименование,Описание,Цена\nПион,{long_desc},1000\n".encode()
    headers, rows = preview(big_csv, "csv")
    assert headers == ["Наименование", "Описание", "Цена"]
    assert len(rows[0][1]) == 150_000

    # UTF-16 с табуляцией и длинный заголовок не ломают определение разделителя:
    utf16_tsv = "Атауы\tБағасы\tСаны\nРаушан\t12 000\t5\n".encode("utf-16")
    h16, r16 = preview(utf16_tsv, "csv")
    assert h16 == ["Атауы", "Бағасы", "Саны"]
    assert r16 == [["Раушан", "12 000", "5"]]


def test_trap_structure_baseline() -> None:
    # Заголовок не в первой строке + баннер + пустые колонки по краям:
    banner_xlsx = xlsx_bytes(
        [
            ["Прайс-лист магазина на декабрь"],
            [],
            ["Поставщик:", "ТОО Цветы"],
            [],
            ["Артикул", None, "Наименование", "Цена", "Остаток", None, None],
            ["A-1", None, "Пион", "5000", "3", None, None],
        ]
    )
    h, r = preview(banner_xlsx, "xlsx")
    assert h == ["Артикул", "Колонка 2", "Наименование", "Цена", "Остаток"]
    assert r == [["A-1", None, "Пион", "5000", "3"]]

    # Несколько листов: пустой титульный лист пропускается, берётся лист с каталогом:
    multi_cover = make_multisheet_xlsx(
        [
            ("Титул", []),
            ("Инструкция", [["Заполните таблицу и загрузите её в кабинет"]]),
            ("Каталог", [["Наименование", "Цена"], ["Роза", "3000"]]),
        ]
    )
    mh, mr = preview(multi_cover, "xlsx")
    assert mh == ["Наименование", "Цена"]
    assert mr == [["Роза", "3000"]]

    # Несколько листов с одинаковой шапкой читаются целиком:
    multi_catalog = make_multisheet_xlsx(
        [
            ("Пионы", [["Наименование", "Цена"], ["Пион Сара", "5000"]]),
            ("Розы", [["Наименование", "Цена"], ["Роза Эквадор", "3000"]]),
        ]
    )
    tbl = open_table(multi_catalog, "xlsx")
    assert [row for _, row in tbl.rows] == [["Пион Сара", "5000"], ["Роза Эквадор", "3000"]]

    # Объединённый баннер, вертикально объединённая категория, формат 00000 и формула без кэша:
    fmt_xlsx = make_complex_xlsx(
        [
            ["Прайс-лист"],
            ["Артикул", "Наименование", "Цена", "Категория"],
            [123, "Пион", "=1000*2", "Цветы"],
            [124, "Роза", 3000, None],
        ],
        merges=["A1:D1", "D3:D4"],
        number_formats={"A3": "00000"},
    )
    fh, fmt_rows = preview(fmt_xlsx, "xlsx")
    assert fh == ["Артикул", "Наименование", "Цена", "Категория"]
    assert fmt_rows[0] == ["00123", "Пион", "=1000*2", "Цветы"]
    assert fmt_rows[1] == [124, "Роза", 3000, "Цветы"]

    # Полностью пустой xlsx отклоняется с no_header:
    with pytest.raises(FileFormatError, match="no_header"):
        preview(xlsx_bytes([[], []]), "xlsx")

    # CSV с заголовком не в первой строке и точкой с запятой:
    title_csv = csv_bytes(
        [
            ["Прайс-лист от 13.12.2026"],
            [],
            ["Артикул", "Наименование", "Цена"],
            ["A-1", "Пион", "5000"],
        ],
        delimiter=";",
    )
    ch, cr = preview(title_csv, "csv")
    assert ch == ["Артикул", "Наименование", "Цена"]
    assert cr == [["A-1", "Пион", "5000"]]


async def test_trap_wrong_extensions_and_empty_files(
    client: AsyncClient, owner: uuid.UUID, storage: MemoryStorage
) -> None:
    # Пустой файл 0 байт:
    empty_resp = await client.post(
        "/catalog/uploads", files={"file": ("empty.csv", b"", "text/csv")}
    )
    assert empty_resp.status_code == 400
    assert empty_resp.json()["detail"] == "empty_file"

    # Перепутанное расширение не мешает: формат определяется по содержимому.
    csv_as_xlsx = await client.post(
        "/catalog/uploads",
        files={"file": ("fake.xlsx", csv_bytes([["Название"], ["Пион"]]), XLSX)},
    )
    assert csv_as_xlsx.status_code == 201
    map_resp = await client.get(f"/catalog/uploads/{csv_as_xlsx.json()['id']}/mapping")
    assert map_resp.status_code == 200

    xlsx_as_csv = await client.post(
        "/catalog/uploads",
        files={
            "file": ("fake.csv", xlsx_bytes([["Название", "Цена"], ["Пион", 1000]]), "text/csv")
        },
    )
    assert xlsx_as_csv.status_code == 201
    map_csv = await client.get(f"/catalog/uploads/{xlsx_as_csv.json()['id']}/mapping")
    assert map_csv.status_code == 200

    pdf_as_xlsx = await client.post(
        "/catalog/uploads", files={"file": ("scan.xlsx", b"%PDF-1.7 scan", XLSX)}
    )
    assert pdf_as_xlsx.status_code == 422
    assert pdf_as_xlsx.json()["detail"] == "bad_xlsx"

    # Файл только с шапкой (без строк товаров) отклоняется с понятным кодом:
    header_only = await client.post(
        "/catalog/uploads",
        files={"file": ("hdr.csv", csv_bytes([["Наименование", "Цена"]]), "text/csv")},
    )
    assert header_only.status_code == 201
    map_hdr = await client.get(f"/catalog/uploads/{header_only.json()['id']}/mapping")
    assert map_hdr.status_code == 422
    assert map_hdr.json()["detail"] == "no_data_rows"


async def test_trap_duplicates_and_summary_row_baseline(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    rows: list[list[Any]] = [
        ["Артикул", "Наименование", "Цена", "Остаток"],
        ["00123", "Букет пионов", "12 990 ₸", "5 шт"],
        ["00123", "Дубль по артикулу", "10 000", "1"],
        [None, "Роза Эквадор", "5000", "в наличии"],
        [None, "роза   эквадор", "5000", "в наличии"],
        ["-", "Пион с прочерком", "4000", "1"],
        ["-", "Тюльпан с прочерком", "3000", "2"],
        ["Артикул", "Наименование", "Цена", "Остаток"],
        ["1.23E+5", "Сломанный артикул", "1000", "1"],
        ["X" * 101, "Слишком длинный артикул", "1000", "1"],
        [None, "Всего", "17990", "5"],
        [None, "Барлығы:", "17990", "5"],
    ]
    job_id, stats = await _ingest_file(
        client,
        queue,
        storage,
        "traps.xlsx",
        xlsx_bytes(rows),
        XLSX,
        {k: v for k, v in STANDARD_MAPPING.items() if k in rows[0]},
    )
    assert stats["created"] == 4
    assert stats["errors"] == 7
    products = await _products_by_key(owner_engine, owner)
    assert set(products) == {"00123", "Роза Эквадор", "Пион с прочерком", "Тюльпан с прочерком"}
    assert products["00123"].sku == "00123"
    assert products["Пион с прочерком"].sku is None

    body = (await client.get(f"/ingest-jobs/{job_id}")).json()
    reasons = {e["row"]: e["reason"] for e in body["errors"]}
    assert reasons[8] == "повтор строки заголовка пропущен"
    assert "научной записи" in reasons[9]
    assert "длиннее 100" in reasons[10]
    assert reasons[11] == "итоговая строка пропущена"
    assert reasons[12] == "итоговая строка пропущена"
    assert open_table(xlsx_bytes(rows), "xlsx").headers == rows[0]


async def test_trap_second_table_and_header_only_ingest(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    # Две таблицы на одном листе: вторая — с другими заголовками и контактами:
    rows: list[list[Any]] = [
        ["Артикул", "Наименование", "Цена", "Остаток"],
        ["R-1", "Роза 50 см", "2500", ">10"],
        [],
        ["Менеджер", "Телефон", "Город", "Примечание"],
        ["Айгерим", "87011234567", "Алматы", ""],
    ]
    job_id, stats = await _ingest_file(
        client,
        queue,
        storage,
        "two_tables.xlsx",
        xlsx_bytes(rows),
        XLSX,
        {k: v for k, v in STANDARD_MAPPING.items() if k in rows[0]},
    )
    assert stats["created"] == 1
    assert stats["errors"] == 2
    body = (await client.get(f"/ingest-jobs/{job_id}")).json()
    assert len(body["errors"]) == 2
    products = await _products_by_key(owner_engine, owner)
    assert list(products) == ["R1"]
    assert products["R1"].stock is None

    # Прямой запуск run_ingest на файле только с шапкой -> failed:
    upload = await client.post(
        "/catalog/uploads",
        files={"file": ("only_hdr.csv", csv_bytes([["Наименование", "Цена"]]), "text/csv")},
    )
    hdr_job_id = upload.json()["id"]
    await run_ingest(owner, uuid.UUID(hdr_job_id), storage)
    hdr_body = (await client.get(f"/ingest-jobs/{hdr_job_id}")).json()
    assert hdr_body["status"] == "failed"
    assert "нет строк с товарами" in hdr_body["errors"][0]["reason"]


async def test_trap_long_description_and_20k_rows(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    # Очень длинное описание (в xlsx максимум 32 767 символов на ячейку, в csv — >128 КБ):
    long_desc = "Красивый букет с доставкой по Алматы. " * 1300
    long_rows: list[list[Any]] = [
        ["Артикул", "Наименование", "Цена", "Остаток", "Описание"],
        ["LONG-1", "Букет премиум", "45 000 ₸", "5 шт", long_desc],
    ]
    _, long_stats = await _ingest_file(
        client,
        queue,
        storage,
        "long.xlsx",
        xlsx_bytes(long_rows),
        XLSX,
        {k: v for k, v in STANDARD_MAPPING.items() if k in long_rows[0]},
    )
    assert long_stats["created"] == 1
    products = await _products_by_key(owner_engine, owner)
    assert len(products["LONG1"].description) == 32_767

    csv_long = (
        "Артикул,Наименование,Цена,Описание\nLONG-2,Букет CSV,50000," + ("а" * 150_000) + "\n"
    )
    _, csv_stats = await _ingest_file(
        client,
        queue,
        storage,
        "long.csv",
        csv_long.encode("utf-8"),
        "text/csv",
        {"Артикул": "sku", "Наименование": "name", "Цена": "price", "Описание": "description"},
    )
    assert csv_stats["created"] == 1
    products = await _products_by_key(owner_engine, owner)
    assert len(products["LONG2"].description) == 150_000

    # 20 000 строк: время всего импорта и пиковая память чтения файла:
    wb = Workbook(write_only=True)
    ws = wb.create_sheet()
    ws.append(["Артикул", "Наименование", "Цена", "Остаток", "Категория"])
    for i in range(20_000):
        ws.append([f"BULK-{i:05d}", f"Тауар өнім {i}", "12 990 ₸", "5 шт", "Санат"])
    buf = io.BytesIO()
    wb.save(buf)
    bulk_data = buf.getvalue()

    upload = await client.post(
        "/catalog/uploads", files={"file": ("bulk_20k.xlsx", bulk_data, XLSX)}
    )
    assert upload.status_code == 201
    job_id = upload.json()["id"]
    mapping = {
        "Артикул": "sku",
        "Наименование": "name",
        "Цена": "price",
        "Остаток": "stock",
        "Категория": "category",
    }
    confirm = await client.post(f"/catalog/uploads/{job_id}/confirm", json={"mapping": mapping})
    assert confirm.status_code == 202

    started = time.process_time()
    stats = await run_ingest(owner, uuid.UUID(job_id), storage)
    elapsed = time.process_time() - started
    assert stats.created == 20_000 and stats.errors == 0
    assert elapsed < 90.0, f"20k ingest too slow: {elapsed:.2f}s"

    tracemalloc.start()
    table = open_table(bulk_data, "xlsx")
    index = build_index(table.headers, mapping)
    for number, row in table.rows:
        parse_row(number, row, index)
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert peak < 60 * 1024 * 1024, f"20k read peak memory too high: {peak / 1024 / 1024:.1f} MB"
