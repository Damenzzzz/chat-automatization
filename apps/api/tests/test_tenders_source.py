import json
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest

from app.tenders.source import (
    GoszakupSource,
    SourceAccessError,
    SourceError,
    SourceQuery,
    lots_filter,
    parse_lot,
)

URL = "https://ows.test/v3/graphql"


def lot(lot_id: int, **extra: Any) -> dict[str, Any]:
    return {
        "id": lot_id,
        "lotNumber": f"{lot_id}-ЗЦП1",
        "nameRu": f"Бумага офисная А4, лот {lot_id}",
        "descriptionRu": "Бумага для принтера, 80 г/м²",
        "count": 120.5,
        "amount": 1234567.5,
        "customerBin": "123456789012",
        "customerNameRu": "Акимат",
        "trdBuyNumberAnno": "777-1",
        "trdBuyId": 777,
        "plnPointKatoList": ["751110000"],
        "refLotStatusId": 2,
        "RefLotsStatus": {"nameRu": "Опубликован"},
        "RefTradeMethods": {"nameRu": "Запрос ценовых предложений"},
        "Files": [
            {"nameRu": "Техспецификация", "filePath": "https://files.test/1.pdf"},
            {"nameRu": "Плохая ссылка", "filePath": "javascript:alert(1)"},
        ],
        "TrdBuy": {"publishDate": "2026-12-20 10:00:00", "endDate": "2026-12-30 18:00:00"},
        **extra,
    }


def source(handler: Any, **kwargs: Any) -> GoszakupSource:
    async def no_sleep(_: float) -> None:
        return None

    return GoszakupSource(
        "test-token", url=URL, transport=httpx.MockTransport(handler), sleep=no_sleep, **kwargs
    )


def ask(keyword: str) -> SourceQuery:
    return SourceQuery(keyword, now=datetime(2026, 12, 22, 9, tzinfo=UTC))


def reply(lots: list[dict[str, Any]]) -> httpx.Response:
    return httpx.Response(200, json={"data": {"Lots": lots}})


async def test_reads_lots_with_money_in_whole_tenge() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return reply([lot(1)])

    found = await source(handler).search(ask("бумага"))

    assert seen[0].headers["authorization"] == "Bearer test-token"
    variables = json.loads(seen[0].content)["variables"]
    assert variables["filter"] == {
        "nameDescriptionRu": "бумага",
        "indexDate": ["2026-10-23", ""],
    }
    assert len(found) == 1
    item = found[0]
    assert item.external_id == "1"
    assert item.amount_kzt == 1234568
    assert item.quantity == Decimal("120.500")
    assert item.deadline_at == datetime(2026, 12, 30, 13, 0, tzinfo=UTC)
    assert item.url == "https://goszakup.gov.kz/ru/announce/index/777"
    assert item.files == ({"name": "Техспецификация", "url": "https://files.test/1.pdf"},)
    assert item.method == "Запрос ценовых предложений"


def test_amount_is_parsed_without_float_error() -> None:
    raw = json.loads('{"id": 5, "nameRu": "Лот", "amount": 0.1e1}', parse_float=Decimal)
    assert parse_lot(raw) is not None
    parsed = parse_lot({"id": 6, "nameRu": "Лот", "amount": Decimal("1000000.49")})
    assert parsed is not None and parsed.amount_kzt == 1000000


def test_kazakh_keyword_searches_kazakh_text() -> None:
    assert lots_filter(ask("қағаз")) == {
        "nameDescriptionKz": "қағаз",
        "indexDate": ["2026-10-23", ""],
    }


def test_bad_rows_are_skipped() -> None:
    assert parse_lot({"id": "x", "nameRu": "Лот"}) is None
    assert parse_lot({"id": 1}) is None
    cleaned = parse_lot({"id": 2, "nameRu": "Лот\x00 с мусором", "amount": -5})
    assert cleaned is not None
    assert cleaned.title == "Лот с мусором"
    assert cleaned.amount_kzt is None


async def test_pages_follow_last_id_and_stop_at_limit() -> None:
    afters: list[Any] = []

    def handler(request: httpx.Request) -> httpx.Response:
        variables = json.loads(request.content)["variables"]
        afters.append(variables.get("after"))
        start = variables.get("after") or 0
        return reply([lot(start + 1), lot(start + 2)])

    found = await source(handler, page_size=2, max_pages=3).search(ask("бумага"))

    assert afters == [None, 2, 4]
    assert [item.external_id for item in found] == ["1", "2", "3", "4", "5", "6"]


async def test_short_page_ends_paging() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return reply([lot(1)])

    await source(handler, page_size=2).search(ask("бумага"))
    assert calls == 1


async def test_unauthorized_is_clear_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text="Unauthorized")

    with pytest.raises(SourceAccessError, match="нет доступа"):
        await source(handler).search(ask("бумага"))


async def test_retries_rate_limit_and_server_errors() -> None:
    answers = [httpx.Response(429), httpx.Response(503), reply([lot(1)])]

    def handler(request: httpx.Request) -> httpx.Response:
        return answers.pop(0)

    found = await source(handler).search(ask("бумага"))
    assert [item.external_id for item in found] == ["1"]


async def test_gives_up_after_retries() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(500)

    with pytest.raises(SourceError, match="500"):
        await source(handler).search(ask("бумага"))
    assert calls == 4


async def test_timeouts_are_retried_then_reported() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("slow", request=request)

    with pytest.raises(SourceError, match="не отвечает"):
        await source(handler).search(ask("бумага"))


async def test_graphql_errors_are_reported() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"errors": [{"message": "Unknown field"}], "data": None})

    with pytest.raises(SourceError, match="Unknown field"):
        await source(handler).search(ask("бумага"))


async def test_stops_when_portal_says_there_is_no_next_page() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        body = {
            "data": {"Lots": [lot(calls * 10), lot(calls * 10 + 1)]},
            "extensions": {"pageInfo": {"hasNextPage": calls < 2}},
        }
        return httpx.Response(200, json=body)

    found = await source(handler, page_size=2, max_pages=5).search(ask("бумага"))
    assert calls == 2
    assert len(found) == 4


def test_deleted_lots_and_kazakh_only_fields() -> None:
    assert parse_lot(lot(1, isDeleted=1)) is None
    parsed = parse_lot(
        lot(
            2,
            descriptionRu=None,
            descriptionKz="Принтерге арналған қағаз",
            customerNameRu="",
            customerNameKz="Әкімдік",
            RefBuyTradeMethods={"nameRu": "Открытый конкурс"},
        )
    )
    assert parsed is not None
    assert parsed.description == "Принтерге арналған қағаз"
    assert parsed.customer_name == "Әкімдік"
    assert parsed.method == "Открытый конкурс"


async def test_pages_follow_last_id_from_page_info() -> None:
    afters: list[Any] = []

    def handler(request: httpx.Request) -> httpx.Response:
        variables = json.loads(request.content)["variables"]
        afters.append(variables.get("after"))
        info = {"hasNextPage": len(afters) < 2, "lastId": 50}
        return httpx.Response(
            200, json={"data": {"Lots": [lot(len(afters))]}, "extensions": {"pageInfo": info}}
        )

    found = await source(handler, page_size=1).search(ask("бумага"))

    assert afters == [None, 50]
    assert [item.external_id for item in found] == ["1", "2"]
