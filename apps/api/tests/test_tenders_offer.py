import io
import uuid
import zipfile
from datetime import UTC, date, datetime, timedelta
from typing import Any
from xml.etree import ElementTree

from httpx import AsyncClient
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.storage import MemoryStorage
from app.routers.tender_office import attachment
from app.tenders.documents import warning
from tests.conftest import FakeSender, create_user, login
from tests.tender_helpers import make_tender

PROFILE = {
    "name": "ТОО «Қағаз Әлемі»",
    "bin": "971240001315",
    "address": "Алматы, ул. Абая 1",
    "bank": "АО Kaspi Bank",
    "iik": "kz86 125K ZT50 0410 0100",
    "bik": "caspkzka",
    "director": "Сәрсенов Ә.",
}
CALC: dict[str, Any] = {
    "lines": [
        {"name": "Бумага А4", "unit": "пачка", "quantity": "10", "unit_cost_kzt": 1500},
        {
            "name": "Ручка шариковая",
            "quantity": "2.5",
            "unit_cost_kzt": 101,
            "spec": "Синяя, 0,7 мм",
        },
    ],
    "delivery_kzt": 3000,
    "taxes_kzt": 1000,
    "other_kzt": 500,
    "margin_percent": "20",
}


def test_document_warning_against_deadline() -> None:
    now = datetime(2026, 12, 22, 6, tzinfo=UTC)
    deadline = now + timedelta(days=10)
    assert warning(None, deadline, now) is None
    assert warning(date(2026, 12, 21), deadline, now) == "expired"
    assert warning(date(2026, 12, 25), deadline, now) == "before_deadline"
    assert warning(date(2027, 1, 10), deadline, now) == "soon"
    assert warning(date(2027, 6, 1), deadline, now) is None


def test_attachment_name_is_safe_for_header() -> None:
    header = attachment('смета"\r\nX-Evil: 1.pdf')
    assert "\r" not in header and "\n" not in header
    assert header.count('"') == 2


async def test_calc_saves_price_and_cost(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    tender_id = await make_tender(owner_engine, owner)
    await client.patch(f"/tenders/{tender_id}", json={"amount_kzt": 25_000})

    saved = await client.put(f"/tenders/{tender_id}/calc", json=CALC)

    assert saved.status_code == 200
    body = saved.json()
    assert body["our_price_kzt"] == 24_692 and body["cost_kzt"] == 19_753
    calc = body["calc"]
    assert calc["offer_kzt"] == 24_692 and calc["reserve_kzt"] == 308
    assert calc["over_amount"] is False
    assert calc["lines"][0]["unit"] == "пачка" and calc["lines"][1]["unit"] == "шт."
    assert calc["lines"][1]["spec"] == "Синяя, 0,7 мм"

    bad = await client.put(f"/tenders/{tender_id}/calc", json={**CALC, "margin_percent": "96"})
    assert bad.status_code == 422
    missing = await client.put(
        f"/tenders/{tender_id}/calc",
        json={**CALC, "lines": [{**CALC["lines"][0], "product_id": str(uuid.uuid4())}]},
    )
    assert missing.status_code == 422

    product = await client.post("/products", json={"name": "Бумага Svetocopy", "price": 2100})
    with_product = await client.put(
        f"/tenders/{tender_id}/calc",
        json={**CALC, "lines": [{**CALC["lines"][0], "product_id": product.json()["id"]}]},
    )
    assert with_product.status_code == 200
    assert with_product.json()["calc"]["lines"][0]["product_id"] == product.json()["id"]

    cleared = await client.delete(f"/tenders/{tender_id}/calc")
    assert cleared.json()["calc"] is None


async def test_profile_requires_valid_bin_and_owner(
    client: AsyncClient, sender: FakeSender, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    assert (await client.get("/tenders/profile")).json() is None
    assert (
        await client.put("/tenders/profile", json={**PROFILE, "bin": "971240001316"})
    ).status_code == 422
    assert (
        await client.put("/tenders/profile", json={**PROFILE, "iik": "KZ00125KZT5004100100"})
    ).status_code == 422

    saved = await client.put("/tenders/profile", json=PROFILE)
    assert saved.status_code == 200
    assert saved.json()["iik"] == "KZ86125KZT5004100100"
    assert saved.json()["bik"] == "CASPKZKA"
    again = await client.put("/tenders/profile", json={**PROFILE, "address": "  "})
    assert again.json()["address"] is None

    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)
    assert (await client.get("/tenders/profile")).json()["bin"] == PROFILE["bin"]
    assert (await client.put("/tenders/profile", json=PROFILE)).status_code == 403


async def test_offer_and_spec_documents(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    tender_id = await make_tender(owner_engine, owner, title="Поставка бумаги")
    url = f"/tenders/{tender_id}/paper"
    assert (await client.get(url)).json()["detail"] == "tender_profile_missing"
    await client.put("/tenders/profile", json=PROFILE)
    assert (await client.get(url)).json()["detail"] == "tender_calc_missing"
    await client.put(f"/tenders/{tender_id}/calc", json=CALC)

    pdf = await client.get(url)
    assert pdf.status_code == 200
    assert pdf.headers["content-type"] == "application/pdf"
    assert pdf.content.startswith(b"%PDF")
    assert "attachment" in pdf.headers["content-disposition"]

    docx = await client.get(url, params={"kind": "spec", "format": "docx"})
    assert docx.status_code == 200
    with zipfile.ZipFile(io.BytesIO(docx.content)) as archive:
        assert {"[Content_Types].xml", "_rels/.rels", "word/document.xml"} <= set(
            archive.namelist()
        )
        document = archive.read("word/document.xml").decode()
    ElementTree.fromstring(document)  # noqa: S314 — свой файл, не чужие данные
    assert "Техническая спецификация" in document
    assert "Синяя, 0,7 мм" in document
    assert "Қағаз Әлемі" in document

    offer = await client.get(url, params={"format": "docx"})
    with zipfile.ZipFile(io.BytesIO(offer.content)) as archive:
        text = archive.read("word/document.xml").decode()
    assert "Коммерческое предложение" in text
    assert "24 692 ₸" in text
    assert "KZ86125KZT5004100100" in text


async def test_documents_library_and_checklist(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, storage: MemoryStorage
) -> None:
    deadline = datetime.now(UTC) + timedelta(days=20)
    tender_id = await make_tender(owner_engine, owner, deadline_at=deadline)
    soon = (datetime.now(UTC) + timedelta(days=5)).date().isoformat()

    library = await client.post(
        "/tenders/documents",
        files={"file": ("Лицензия.pdf", b"%PDF-1.4 test", "application/octet-stream")},
        data={"title": "Лицензия на торговлю", "valid_until": soon},
    )
    assert library.status_code == 201
    doc = library.json()
    assert doc["tender_id"] is None and doc["content_type"] == "application/pdf"
    assert doc["warning"] == "soon"

    lot_doc = await client.post(
        "/tenders/documents",
        files={"file": ("spec.docx", b"PK..", "application/octet-stream")},
        data={"tender_id": str(tender_id)},
    )
    assert lot_doc.status_code == 201 and lot_doc.json()["title"] == "spec"

    bad = await client.post(
        "/tenders/documents", files={"file": ("run.exe", b"MZ", "application/octet-stream")}
    )
    assert bad.status_code == 415

    listed = (await client.get("/tenders/documents")).json()
    assert [item["id"] for item in listed] == [doc["id"]]

    checklist = [
        {"text": "Лицензия", "done": True, "document_id": doc["id"]},
        {"text": "Справка об отсутствии долгов"},
    ]
    patched = await client.patch(f"/tenders/{tender_id}", json={"checklist": checklist})
    assert patched.status_code == 200
    card = patched.json()
    assert card["checklist"][0]["document_id"] == doc["id"]
    warnings = {item["id"]: item["warning"] for item in card["documents"]}
    assert warnings[doc["id"]] == "before_deadline"
    assert lot_doc.json()["id"] in warnings

    unknown = await client.patch(
        f"/tenders/{tender_id}",
        json={"checklist": [{"text": "Чужой", "document_id": str(uuid.uuid4())}]},
    )
    assert unknown.status_code == 422

    download = await client.get(f"/tenders/documents/{doc['id']}/file")
    assert download.content == b"%PDF-1.4 test"
    assert "filename*=UTF-8''" in download.headers["content-disposition"]

    moved = await client.patch(
        f"/tenders/documents/{lot_doc.json()['id']}", json={"library": True, "title": "ТЗ"}
    )
    assert moved.json()["tender_id"] is None and moved.json()["title"] == "ТЗ"

    keys = set(storage.objects)
    assert (await client.delete(f"/tenders/documents/{doc['id']}")).status_code == 204
    assert len(storage.objects) == len(keys) - 1
    assert (await client.get(f"/tenders/documents/{doc['id']}/file")).status_code == 404


async def test_results_summary_board_and_export(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    won = await make_tender(owner_engine, owner, title="Выигранный лот")
    lost = await make_tender(owner_engine, owner, title="=HYPERLINK(1)")
    await make_tender(owner_engine, owner, stage="preparing")

    first = await client.patch(
        f"/tenders/{won}", json={"stage": "won", "result_amount_kzt": 450_000}
    )
    assert first.json()["decided_at"] is not None
    await client.patch(f"/tenders/{lost}", json={"stage": "lost", "loss_reason": " Цена  выше "})
    reopened = await client.patch(f"/tenders/{lost}", json={"stage": "submitted"})
    assert reopened.json()["decided_at"] is None
    await client.patch(f"/tenders/{lost}", json={"stage": "lost"})

    summary = (await client.get("/tenders/summary")).json()
    assert (summary["won"], summary["lost"], summary["preparing"]) == (1, 1, 1)
    assert summary["won_amount_kzt"] == 450_000
    assert summary["win_rate"] == "50.0"
    assert summary["reasons"] == [{"reason": "Цена выше", "count": 1}]
    assert (await client.get("/tenders/summary", params={"days": 30})).json()["decided"] == 2

    board = {column["stage"]: column for column in (await client.get("/tenders/board")).json()}
    assert board["won"]["total"] == 1 and board["preparing"]["total"] == 1
    assert "skipped" not in board

    exported = await client.get("/tenders/export")
    assert exported.status_code == 200
    sheet = load_workbook(io.BytesIO(exported.content)).active
    assert sheet is not None
    rows = list(sheet.iter_rows(values_only=True))
    assert rows[0][3] == "Название"
    titles = {row[3] for row in rows[1:]}
    assert "'=HYPERLINK(1)" in titles
    assert any(row[11] == 450_000 for row in rows[1:])


async def test_lots_filtered_by_deadline_window(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    start = datetime(2027, 1, 1, tzinfo=UTC)
    inside = await make_tender(owner_engine, owner, deadline_at=start + timedelta(days=3))
    await make_tender(owner_engine, owner, deadline_at=start + timedelta(days=40))
    await make_tender(owner_engine, owner, deadline_at=start + timedelta(days=4), stage="skipped")

    page = await client.get(
        "/tenders",
        params={
            "deadline_from": start.isoformat(),
            "deadline_to": (start + timedelta(days=31)).isoformat(),
            "open_only": "true",
            "sort": "deadline",
        },
    )

    assert [item["id"] for item in page.json()["items"]] == [str(inside)]
