import uuid
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.catalog.ingest import run_ingest
from app.catalog.sync import SYNC_SHEET, due_syncs, needs_decision, sync_sheet
from app.core.http import get_http_client
from app.core.storage import MemoryStorage
from tests.conftest import FakeSender, RecordingQueue, create_user, login

SHEET = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
URL = f"https://docs.google.com/spreadsheets/d/{SHEET}/edit#gid=5"
MAPPING = {"Артикул": "sku", "Название": "name", "Цена": "price", "Остаток": "stock"}
HEADER = ",".join(MAPPING)


class Sheet:
    """Таблица, содержимое которой меняет тест."""

    def __init__(self, *rows: str) -> None:
        self.rows, self.header, self.status, self.told = list(rows), HEADER, 200, list[str]()
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self.answer))

    def answer(self, request: httpx.Request) -> httpx.Response:
        if self.status != 200:
            return httpx.Response(self.status, content=b"<html></html>")
        body = "\n".join([self.header, *self.rows]) + "\n"
        return httpx.Response(
            200, content=body.encode(), headers={"content-type": "text/csv; charset=utf-8"}
        )

    async def notify(self, tenant_id: uuid.UUID, message: str) -> None:
        self.told.append(message)


Sync = Callable[..., Any]


@pytest.fixture
def sheet() -> Sheet:
    return Sheet(*(f"A-{n},Букет {n},{n}000,{n}" for n in range(1, 11)))


@pytest.fixture
async def source(
    client: AsyncClient,
    app: FastAPI,
    owner: uuid.UUID,
    storage: MemoryStorage,
    sheet: Sheet,
) -> str:
    app.dependency_overrides[get_http_client] = lambda: sheet.http
    return await load(client, owner, storage)


async def load(client: AsyncClient, owner: uuid.UUID, storage: MemoryStorage) -> str:
    upload = (await client.post("/catalog/uploads/gsheet", json={"url": URL})).json()
    confirm = await client.post(
        f"/catalog/uploads/{upload['id']}/confirm", json={"mapping": MAPPING, "auto_sync": True}
    )
    assert confirm.status_code == 202, confirm.text
    await run_ingest(owner, uuid.UUID(upload["id"]), storage)
    return str(upload["source_id"])


@pytest.fixture
def sync(owner: uuid.UUID, source: str, sheet: Sheet, storage: MemoryStorage) -> Sync:
    async def run(*, force: bool = False) -> str:
        return await sync_sheet(
            owner, uuid.UUID(source), sheet.http, storage, sheet.notify, force=force
        )

    return run


async def names(client: AsyncClient) -> set[str]:
    items = (await client.get("/products")).json()["items"]
    return {item["name"] for item in items}


async def card(client: AsyncClient) -> dict[str, Any]:
    [item] = (await client.get("/catalog/sheets")).json()
    return dict(item)


async def test_new_price_and_new_row_reach_the_catalog(
    client: AsyncClient, sheet: Sheet, sync: Sync, storage: MemoryStorage
) -> None:
    files = len(storage.objects)
    sheet.rows[0] = "A-1,Букет 1,1500,1"
    sheet.rows.append("A-11,Букет 11,11000,3")

    assert await sync() == "done"

    items = {i["name"]: i for i in (await client.get("/products")).json()["items"]}
    assert items["Букет 1"]["price"] == 1500 and "Букет 11" in items
    assert len(storage.objects) == files
    assert await sync() == "unchanged"
    state = await card(client)
    assert (state["error"], state["products"], state["auto_sync"]) == (None, 11, True)


async def test_removed_row_hides_product_and_returned_row_shows_it(
    client: AsyncClient, sheet: Sheet, sync: Sync
) -> None:
    gone = sheet.rows.pop()
    await sync()
    assert "Букет 10" not in await names(client)
    assert (await card(client))["hidden"] == 1 and sheet.told == []

    sheet.rows.append(gone)
    await sync()
    assert "Букет 10" in await names(client)
    assert (await card(client))["hidden"] == 0


async def test_product_hidden_by_the_shop_stays_hidden(
    client: AsyncClient, sheet: Sheet, sync: Sync
) -> None:
    items = (await client.get("/products")).json()["items"]
    mine = next(i for i in items if i["name"] == "Букет 2")
    await client.patch(f"/products/{mine['id']}", json={"is_active": False})

    sheet.rows[1] = "A-2,Букет 2,2500,2"
    await sync()
    assert "Букет 2" not in await names(client)


async def test_row_with_a_broken_price_is_not_a_missing_product(
    client: AsyncClient, sheet: Sheet, sync: Sync
) -> None:
    sheet.rows[3] = "A-4,Букет 4,договорная,4"
    await sync()
    assert "Букет 4" in await names(client)
    state = await card(client)
    assert state["skipped"] == 1 and state["skipped_rows"][0]["row"] == 5


@pytest.mark.parametrize(
    ("action", "left", "after"), [("hide", 4, (4, 6, 0)), ("keep", 10, (4, 0, 0))]
)
async def test_many_missing_rows_wait_for_the_owner(
    client: AsyncClient,
    sheet: Sheet,
    sync: Sync,
    source: str,
    action: str,
    left: int,
    after: tuple[int, int, int],
) -> None:
    del sheet.rows[4:]
    await sync()
    assert len(await names(client)) == 10
    state = await card(client)
    assert state["pending"] == 6 and len(state["pending_names"]) == 5
    assert len(sheet.told) == 1 and "6 товаров" in sheet.told[0]

    sheet.rows[0] = "A-1,Букет 1,1700,1"
    await sync()
    assert len(sheet.told) == 1

    answer = await client.post(f"/catalog/sheets/{source}/missing", json={"action": action})
    body = answer.json()
    assert (body["products"], body["hidden"], body["pending"]) == after
    assert len(await names(client)) == left

    sheet.rows[0] = "A-1,Букет 1,1800,1"
    await sync()
    assert len(await names(client)) == left and len(sheet.told) == 1


async def test_failures_keep_the_catalog_and_are_told_once(
    client: AsyncClient, sheet: Sheet, sync: Sync
) -> None:
    sheet.header = HEADER.replace("Цена", "Стоимость")
    assert await sync() == await sync() == "sheet_columns_changed"
    assert len(await names(client)) == 10 and len(sheet.told) == 1

    sheet.status = 403
    assert await sync() == "sheet_not_public"
    assert (await card(client))["error"] == "sheet_not_public" and len(sheet.told) == 2

    sheet.header, sheet.status = HEADER, 200
    assert await sync() == "done"
    assert (await card(client))["error"] is None


async def test_empty_sheet_does_not_empty_the_catalog(
    client: AsyncClient, sheet: Sheet, sync: Sync
) -> None:
    sheet.rows.clear()
    assert await sync() not in ("done", "unchanged")
    assert len(await names(client)) == 10


async def test_manual_edit_lives_until_the_sheet_changes_or_is_refreshed(
    client: AsyncClient, sheet: Sheet, sync: Sync
) -> None:
    await sync()
    items = (await client.get("/products")).json()["items"]
    mine = next(i for i in items if i["name"] == "Букет 1")
    await client.patch(f"/products/{mine['id']}", json={"price": 7})

    assert await sync() == "unchanged"
    price = f"/products/{mine['id']}"
    assert (await client.get(price)).json()["price"] == 7
    assert await sync(force=True) == "done"
    assert (await client.get(price)).json()["price"] == 1000


async def test_same_sheet_is_one_source(
    client: AsyncClient, owner: uuid.UUID, storage: MemoryStorage, source: str
) -> None:
    assert await load(client, owner, storage) == source
    assert (await card(client))["id"] == source


async def test_schedule_switch_and_manual_refresh(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    queue: RecordingQueue,
    source: str,
) -> None:
    key = (owner, uuid.UUID(source))
    assert key not in await due_syncs()
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE catalog_sources SET checked_at = now() - interval '31 min' WHERE id = :i"),
            {"i": source},
        )
    assert key in await due_syncs()

    off = await client.patch(f"/catalog/sheets/{source}", json={"auto_sync": False})
    assert off.json()["auto_sync"] is False
    assert key not in await due_syncs()

    assert (await client.post(f"/catalog/sheets/{source}/sync")).status_code == 202
    assert queue.jobs[-1] == (SYNC_SHEET, (str(owner), source, True))


async def test_another_shop_does_not_see_the_sheet(
    client: AsyncClient, sender: FakeSender, owner_engine: AsyncEngine, source: str
) -> None:
    _, _, phone = await create_user(owner_engine)
    await login(client, sender, phone)

    assert (await client.get("/catalog/sheets")).json() == []
    path = f"/catalog/sheets/{source}"
    assert (await client.patch(path, json={"auto_sync": False})).status_code == 404
    assert (await client.post(f"{path}/sync")).status_code == 404
    assert (await client.post(f"{path}/missing", json={"action": "hide"})).status_code == 404


@pytest.mark.parametrize(
    ("missing", "total", "ask"),
    [(1, 2, False), (4, 4, False), (5, 10, True), (5, 100, False), (31, 100, True)],
)
def test_when_to_ask(missing: int, total: int, ask: bool) -> None:
    assert needs_decision(missing, total) is ask
