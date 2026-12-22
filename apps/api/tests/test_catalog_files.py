import io
import time
import uuid
import zipfile
from typing import Any

import pytest
import xlwt
from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.catalog.ingest import run_ingest
from app.catalog.normalize import NormalizeError, parse_price
from app.catalog.reader import OLE_MAGIC, FileFormatError, open_table, preview
from app.core.storage import MemoryStorage
from tests.conftest import RecordingQueue
from tests.files import XLSX, xlsx_bytes

pytestmark = pytest.mark.usefixtures("database")

XLS = "application/vnd.ms-excel"
MAPPING = {
    "Артикул": "sku",
    "Атауы": "name",
    "Бағасы": "price",
    "Саны": "stock",
    "Санаты": "category",
}


async def _ingest(
    client: AsyncClient,
    queue: RecordingQueue,
    storage: MemoryStorage,
    name: str,
    data: bytes,
    content_type: str,
    mapping: dict[str, str | None],
) -> dict[str, Any]:
    upload = await client.post("/catalog/uploads", files={"file": (name, data, content_type)})
    assert upload.status_code == 201, upload.text
    job_id = upload.json()["id"]
    confirm = await client.post(f"/catalog/uploads/{job_id}/confirm", json={"mapping": mapping})
    assert confirm.status_code == 202, confirm.text
    _, (tenant_id, _) = queue.jobs[-1]
    await run_ingest(uuid.UUID(str(tenant_id)), uuid.UUID(job_id), storage)
    body: dict[str, Any] = (await client.get(f"/ingest-jobs/{job_id}")).json()
    return body


async def _products(engine: AsyncEngine, tenant_id: uuid.UUID) -> dict[str, Any]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT coalesce(sku, name) AS key, * FROM products WHERE tenant_id = :t"),
            {"t": tenant_id},
        )
        return {r.key: r for r in rows}


def _xls() -> bytes:
    wb = xlwt.Workbook(encoding="utf-8")
    ws = wb.add_sheet("Тауарлар")
    ws.write(0, 0, "Прайс-парақ, 22.12.2026")
    for col, title in enumerate(MAPPING):
        ws.write(2, col, title)
    ws.write(3, 0, 42, xlwt.easyxf(num_format_str="00000"))
    ws.write(3, 1, "Қызғалдақ әдемі")
    ws.write(3, 2, 12990)
    ws.write(3, 3, 5)
    ws.write_merge(3, 4, 4, 4, "Гүлдер")
    ws.write(4, 0, "RS-1")
    ws.write(4, 1, "Раушан гүлі")
    ws.write(4, 2, "1.250,00")
    ws.write(4, 3, "есть")
    ws.write(5, 0, "RS-2")
    ws.write(5, 1, "Пион")
    ws.write(5, 2, "от 5000")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def test_old_excel_file_is_imported(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    data = _xls()
    assert data.startswith(OLE_MAGIC)
    mapping = await client.post("/catalog/uploads", files={"file": ("old.xls", data, XLS)})
    assert mapping.status_code == 201
    proposal = await client.get(f"/catalog/uploads/{mapping.json()['id']}/mapping")
    assert proposal.status_code == 200
    assert [c["column"] for c in proposal.json()["columns"]] == list(MAPPING)

    body = await _ingest(client, queue, storage, "old.xls", data, XLS, dict(MAPPING))
    assert body["status"] == "done"
    assert body["errors"] == [
        {
            "row": 6,
            "sheet": None,
            "reason": "цена «от 5000» — не одна точная сумма; укажите точную цену цифрами",
        }
    ]
    products = await _products(owner_engine, owner)
    assert (products["00042"].name, products["00042"].price, products["00042"].stock) == (
        "Қызғалдақ әдемі",
        12990,
        5,
    )
    assert products["00042"].category == products["RS-1"].category == "Гүлдер"
    assert (products["RS-1"].price, products["RS-1"].stock) == (1250, None)


async def test_tab_separated_text_named_xls_is_read_as_table(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue, storage: MemoryStorage
) -> None:
    data = "Наименование\tЦена\tОстаток\nПион\t12 990 тг\tнет\n".encode("cp1251")
    body = await _ingest(
        client,
        queue,
        storage,
        "export.xls",
        data,
        XLS,
        {"Наименование": "name", "Цена": "price", "Остаток": "stock"},
    )
    assert body["status"] == "done"
    assert body["stats"]["created"] == 1


def _ods() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("mimetype", "application/vnd.oasis.opendocument.spreadsheet")
        zf.writestr("content.xml", "<office:document-content/>")
    return buf.getvalue()


@pytest.mark.parametrize(
    ("name", "data", "code"),
    [
        (
            "secret.xlsx",
            OLE_MAGIC + b"\x00" * 512 + "EncryptedPackage".encode("utf-16-le"),
            "encrypted",
        ),
        ("price.ods", _ods(), "only_xlsx_or_csv"),
        ("price.xlsx", _ods(), "ods"),
        ("1c.xls", b"\xef\xbb\xbf<html><body><table><tr><td>1</td></tr></table>", "markup"),
        ("scan.xls", b"%PDF-1.7", "bad_xlsx"),
    ],
)
async def test_unreadable_files_are_rejected_on_upload(
    client: AsyncClient, owner: uuid.UUID, name: str, data: bytes, code: str
) -> None:
    response = await client.post("/catalog/uploads", files={"file": (name, data, XLSX)})
    assert response.status_code in (415, 422)
    assert response.json()["detail"] == code


async def test_broken_old_excel_fails_with_plain_reason(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue, storage: MemoryStorage
) -> None:
    upload = await client.post(
        "/catalog/uploads", files={"file": ("bad.xls", OLE_MAGIC + b"\x01" * 600, XLS)}
    )
    assert upload.status_code == 201
    job_id = upload.json()["id"]
    assert (await client.get(f"/catalog/uploads/{job_id}/mapping")).json()["detail"] == "bad_xlsx"
    await run_ingest(owner, uuid.UUID(job_id), storage)
    body = (await client.get(f"/ingest-jobs/{job_id}")).json()
    assert body["status"] == "failed"
    assert body["errors"][0]["reason"].startswith("Excel-файл повреждён или не открывается")


def _with_parts(base: bytes, parts: dict[str, bytes]) -> bytes:
    out = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(base)) as zin,
        zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout,
    ):
        for item in zin.infolist():
            content = (
                parts.pop(item.filename) if item.filename in parts else zin.read(item.filename)
            )
            zout.writestr(item, content)
        for name, content in parts.items():
            zout.writestr(name, content)
    return out.getvalue()


async def test_macros_are_ignored_and_data_is_read(
    client: AsyncClient,
    owner: uuid.UUID,
    queue: RecordingQueue,
    storage: MemoryStorage,
    owner_engine: AsyncEngine,
) -> None:
    base = xlsx_bytes([["Наименование", "Цена"], ["Пион", 5000]])
    data = _with_parts(base, {"xl/vbaProject.bin": b'Attribute VB_Name = "Shell"' * 50})
    body = await _ingest(
        client, queue, storage, "macro.xlsm", data, XLSX, {"Наименование": "name", "Цена": "price"}
    )
    assert body["status"] == "done"
    assert (await _products(owner_engine, owner))["Пион"].price == 5000


async def test_external_link_formula_points_to_row(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue, storage: MemoryStorage
) -> None:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.append(["Наименование", "Цена"])
    ws.append(["Пион", "='[поставщик.xlsx]Лист1'!B2"])
    ws.append(["Роза", 3000])
    buf = io.BytesIO()
    wb.save(buf)
    body = await _ingest(
        client,
        queue,
        storage,
        "links.xlsx",
        buf.getvalue(),
        XLSX,
        {"Наименование": "name", "Цена": "price"},
    )
    assert body["stats"]["created"] == 1
    [error] = body["errors"]
    assert error["row"] == 2
    assert error["reason"].startswith("в цене формула «='[поставщик.xlsx]Лист1'!B2» без результата")


def test_xml_entity_bomb_is_rejected_quickly() -> None:
    base = xlsx_bytes([["Наименование", "Цена"], ["LOL", 5000]])
    entities = b"".join(b'<!ENTITY a%d "%s">' % (i, (b"&a%d;" % (i - 1)) * 10) for i in range(1, 9))
    dtd = b'<?xml version="1.0"?><!DOCTYPE worksheet [<!ENTITY a0 "lol">' + entities + b"]>"
    with zipfile.ZipFile(io.BytesIO(base)) as zf:
        sheet = zf.read("xl/worksheets/sheet1.xml")
    data = _with_parts(base, {"xl/worksheets/sheet1.xml": dtd + sheet.replace(b"LOL", b"&a8;")})
    started = time.process_time()
    with pytest.raises(FileFormatError, match="bad_xlsx"):
        preview(data, "xlsx")
    assert time.process_time() - started < 2


def test_kazakh_ansi_csv_keeps_kazakh_letters() -> None:
    data = "Атауы;Бағасы;Саны\nҚызғалдақ әдемі;5 000 тг;бар\nҮлкен гүл;7000;жоқ\n".encode("kz1048")
    table = open_table(data, "csv")
    assert table.headers == ["Атауы", "Бағасы", "Саны"]
    assert [row for _, row in table.rows] == [
        ["Қызғалдақ әдемі", "5 000 тг", "бар"],
        ["Үлкен гүл", "7000", "жоқ"],
    ]


async def test_errors_name_the_sheet_when_sheets_are_joined(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue, storage: MemoryStorage
) -> None:
    wb = Workbook()
    first = wb.active
    assert first is not None
    first.title = "Склад 1"
    first.append(["Артикул", "Наименование", "Цена"])
    first.append(["A1", "Пион", 5000])
    second = wb.create_sheet("Склад 2")
    second.append(["Артикул", "Наименование", "Цена"])
    second.append(["B1", "Роза", 3000])
    second.append(["A1", "Пион белый", 5500])
    second.append(["B2", "Тюльпан", "договорная"])
    buf = io.BytesIO()
    wb.save(buf)
    body = await _ingest(
        client,
        queue,
        storage,
        "two.xlsx",
        buf.getvalue(),
        XLSX,
        {"Артикул": "sku", "Наименование": "name", "Цена": "price"},
    )
    assert body["stats"]["created"] == 2
    assert [(e["sheet"], e["row"]) for e in body["errors"]] == [("Склад 2", 3), ("Склад 2", 4)]
    assert "уже есть в строке 2 листа «Склад 1»" in body["errors"][0]["reason"]


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("12 990 тг", 12990), ("1.250,00", 1250), ("5000 теңге", 5000), (" 7 500 ₸ ", 7500)],
)
def test_price_formats_from_shops(raw: str, expected: int) -> None:
    assert parse_price(raw) == expected


@pytest.mark.parametrize(
    ("raw", "hint"),
    [
        ("от 5000", "не одна точная сумма"),
        ("5000-7000", "не одна точная сумма"),
        ("-100", "меньше нуля — укажите цену без минуса"),
        ("по запросу", "укажите цену цифрами"),
    ],
)
def test_price_errors_say_what_to_fix(raw: str, hint: str) -> None:
    with pytest.raises(NormalizeError, match=hint):
        parse_price(raw)


async def test_export_escapes_formulas_and_reimports_unchanged(
    client: AsyncClient, owner: uuid.UUID, queue: RecordingQueue, storage: MemoryStorage
) -> None:
    source = (
        "Артикул;Наименование;Цена;Остаток;Цвет\n"
        '+7701;"=HYPERLINK(""http://evil"",""клик"")";5000;;@красный\n'
        "-15;Пион;12990;3;\n"
    ).encode()
    mapping: dict[str, str | None] = {
        "Артикул": "sku",
        "Наименование": "name",
        "Цена": "price",
        "Остаток": "stock",
        "Цвет": "attributes.Цвет",
    }
    first = await _ingest(client, queue, storage, "in.csv", source, "text/csv", mapping)
    assert first["stats"]["created"] == 2

    response = await client.get("/products/export")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    exported = response.content.decode("utf-8-sig")
    lines = exported.splitlines()
    assert lines[0] == "Артикул;Наименование;Цена;Остаток;Категория;Описание;Фото;Цвет"
    assert '\'+7701;"\'=HYPERLINK(""http://evil"",""клик"")";5000;;;;;\'@красный' in lines
    assert "'-15;Пион;12990;3;;;;" in lines

    mapping |= {"Категория": "category", "Описание": "description", "Фото": "image_url"}
    again = await _ingest(
        client, queue, storage, "catalog.csv", response.content, "text/csv", mapping
    )
    assert (again["stats"]["unchanged"], again["stats"]["created"]) == (2, 0)
    assert again["stats"]["updated"] == again["stats"]["errors"] == 0


async def test_export_requires_catalog_role(client: AsyncClient) -> None:
    assert (await client.get("/products/export")).status_code == 401
