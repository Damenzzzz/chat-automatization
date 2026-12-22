import asyncio
import json
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any, Protocol
from zoneinfo import ZoneInfo

import httpx
import structlog

from app.core.config import get_settings

log = structlog.get_logger()

# Не подтверждено документацией портала: формат дат без зоны и часовой пояс,
# адрес страницы объявления. Проверить на первом живом ответе.
PORTAL_TZ = ZoneInfo("Asia/Almaty")
DATE_FORMATS = ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d")
ANNOUNCE_URL = "https://goszakup.gov.kz/ru/announce/index/{trd_buy_id}"
# Коды статусов лота схема не объясняет: пока не фильтруем по ним на стороне портала.
# Сумму и места поставки тоже проверяем у себя: смысл фильтров amount и plnPointKatoList
# (диапазон или список, префикс или точный код) схема не описывает.
OPEN_LOT_STATUS_IDS: tuple[int, ...] = ()
# Порядок выдачи не описан: без нижней границы первые страницы могут занять старые лоты.
# Открытый диапазон «с даты» в indexDate взят из работающих сторонних клиентов портала,
# в схеме его нет. extensions.pageInfo (hasNextPage, lastId) описан на странице
# goszakup.gov.kz/ru/developer/ows_v3.
LOOKBACK = timedelta(days=60)

PAGE_SIZE = 100
MAX_PAGES = 10
RETRIES = 3
TIMEOUT = httpx.Timeout(20.0, connect=5.0)
KAZAKH_LETTERS = re.compile("[әғқңөұүһі]", re.IGNORECASE)
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

LOTS_QUERY = """
query($filter: LotsFiltersInput, $limit: Int, $after: Int) {
  Lots(filter: $filter, limit: $limit, after: $after) {
    id lotNumber nameRu nameKz descriptionRu descriptionKz count amount customerBin
    customerNameRu customerNameKz trdBuyNumberAnno trdBuyId plnPointKatoList refLotStatusId
    isDeleted
    RefLotsStatus { nameRu }
    RefTradeMethods { nameRu }
    RefBuyTradeMethods { nameRu }
    Files { nameRu originalName filePath }
    TrdBuy { publishDate startDate endDate refBuyStatusId RefBuyStatus { nameRu } }
  }
}
"""


class SourceError(Exception):
    pass


class SourceAccessError(SourceError):
    def __init__(self) -> None:
        super().__init__("нет доступа к API портала: проверьте токен")


@dataclass(frozen=True)
class SourceQuery:
    keyword: str
    now: datetime


@dataclass(frozen=True)
class PortalLot:
    external_id: str
    title: str
    lot_number: str | None = None
    announce_number: str | None = None
    description: str | None = None
    customer_name: str | None = None
    customer_bin: str | None = None
    amount_kzt: int | None = None
    quantity: Decimal | None = None
    kato: tuple[str, ...] = ()
    method: str | None = None
    portal_status: str | None = None
    deadline_at: datetime | None = None
    published_at: datetime | None = None
    url: str | None = None
    files: tuple[dict[str, str], ...] = field(default_factory=tuple)


class TenderSource(Protocol):
    name: str

    async def search(self, query: SourceQuery) -> list[PortalLot]: ...


def clean(value: Any, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    text = CONTROL.sub("", value).strip()
    return text[:limit] or None


def tenge(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        amount = value if isinstance(value, Decimal) else Decimal(str(value))
        if not amount.is_finite() or amount < 0:
            return None
        return int(amount.to_integral_value(rounding=ROUND_HALF_UP))
    except (InvalidOperation, ValueError):
        return None


def quantity(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        amount = value if isinstance(value, Decimal) else Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    if not amount.is_finite() or amount < 0 or amount >= Decimal("1e15"):
        return None
    return amount.quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)


def portal_time(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        moment = None
        for fmt in DATE_FORMATS:
            try:
                moment = datetime.strptime(text, fmt)
                break
            except ValueError:
                continue
    if moment is None:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=PORTAL_TZ)


def https_url(value: Any) -> str | None:
    text = clean(value, 2048)
    if text is None or not text.lower().startswith("https://") or any(c.isspace() for c in text):
        return None
    return text


def ref_name(value: Any) -> str | None:
    return clean(value.get("nameRu"), 300) if isinstance(value, dict) else None


def parse_lot(raw: dict[str, Any]) -> PortalLot | None:
    lot_id = raw.get("id")
    if not isinstance(lot_id, int) or isinstance(lot_id, bool):
        return None
    if raw.get("isDeleted") == 1:
        return None
    title = clean(raw.get("nameRu"), 1000) or clean(raw.get("nameKz"), 1000)
    if title is None:
        return None
    buy: dict[str, Any] = raw["TrdBuy"] if isinstance(raw.get("TrdBuy"), dict) else {}
    trd_buy_id = raw.get("trdBuyId")
    files = []
    for item in raw.get("Files") or []:
        if not isinstance(item, dict):
            continue
        link = https_url(item.get("filePath"))
        if link:
            name = clean(item.get("nameRu"), 300) or clean(item.get("originalName"), 300)
            files.append({"name": name or "Документ", "url": link})
    kato = tuple(
        code.strip()[:16]
        for code in raw.get("plnPointKatoList") or []
        if isinstance(code, str) and code.strip()
    )
    return PortalLot(
        external_id=str(lot_id),
        title=title,
        lot_number=clean(raw.get("lotNumber"), 64),
        announce_number=clean(raw.get("trdBuyNumberAnno"), 64),
        description=clean(raw.get("descriptionRu"), 20_000)
        or clean(raw.get("descriptionKz"), 20_000),
        customer_name=clean(raw.get("customerNameRu"), 500)
        or clean(raw.get("customerNameKz"), 500),
        customer_bin=clean(raw.get("customerBin"), 12),
        amount_kzt=tenge(raw.get("amount")),
        quantity=quantity(raw.get("count")),
        kato=kato,
        method=ref_name(raw.get("RefBuyTradeMethods")) or ref_name(raw.get("RefTradeMethods")),
        portal_status=ref_name(raw.get("RefLotsStatus")) or ref_name(buy.get("RefBuyStatus")),
        deadline_at=portal_time(buy.get("endDate")),
        published_at=portal_time(buy.get("publishDate")),
        url=(
            ANNOUNCE_URL.format(trd_buy_id=trd_buy_id)
            if isinstance(trd_buy_id, int) and not isinstance(trd_buy_id, bool)
            else None
        ),
        files=tuple(files[:30]),
    )


def lots_filter(query: SourceQuery) -> dict[str, Any]:
    kazakh = KAZAKH_LETTERS.search(query.keyword)
    field_name = "nameDescriptionKz" if kazakh else "nameDescriptionRu"
    since = (query.now - LOOKBACK).astimezone(PORTAL_TZ).date().isoformat()
    result: dict[str, Any] = {field_name: query.keyword, "indexDate": [since, ""]}
    if OPEN_LOT_STATUS_IDS:
        result["refLotStatusId"] = list(OPEN_LOT_STATUS_IDS)
    return result


def page_info(body: dict[str, Any]) -> dict[str, Any]:
    extensions = body.get("extensions")
    info = extensions.get("pageInfo") if isinstance(extensions, dict) else None
    return info if isinstance(info, dict) else {}


def has_next(body: dict[str, Any], full_page: bool) -> bool:
    known = page_info(body).get("hasNextPage")
    return known if isinstance(known, bool) else full_page


def last_id(body: dict[str, Any], ids: list[int]) -> int | None:
    known = page_info(body).get("lastId")
    if isinstance(known, int) and not isinstance(known, bool):
        return known
    return ids[-1] if ids else None


class GoszakupSource:
    name = "goszakup"

    def __init__(
        self,
        token: str,
        *,
        url: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        page_size: int = PAGE_SIZE,
        max_pages: int = MAX_PAGES,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.token = token
        self.url = url or get_settings().goszakup_url
        self.transport = transport
        self.page_size = page_size
        self.max_pages = max_pages
        self.sleep = sleep

    async def _post(self, client: httpx.AsyncClient, payload: dict[str, Any]) -> dict[str, Any]:
        for attempt in range(RETRIES + 1):
            try:
                response = await client.post(self.url, json=payload)
            except httpx.TransportError as exc:
                if attempt == RETRIES:
                    raise SourceError("портал не отвечает") from exc
                await self.sleep(2**attempt)
                continue
            if response.status_code in (401, 403):
                raise SourceAccessError
            if response.status_code == 429 or response.status_code >= 500:
                if attempt == RETRIES:
                    raise SourceError(f"портал ответил {response.status_code}")
                await self.sleep(2**attempt)
                continue
            if response.status_code != 200:
                raise SourceError(f"портал ответил {response.status_code}")
            try:
                body = json.loads(response.content, parse_float=Decimal)
            except ValueError as exc:
                raise SourceError("портал вернул не JSON") from exc
            if not isinstance(body, dict):
                raise SourceError("портал вернул неожиданный ответ")
            if body.get("errors"):
                first = body["errors"][0] if isinstance(body["errors"], list) else {}
                message = first.get("message") if isinstance(first, dict) else None
                raise SourceError(f"ошибка запроса: {clean(message, 200) or 'без описания'}")
            return body
        raise SourceError("портал не отвечает")  # pragma: no cover

    async def search(self, query: SourceQuery) -> list[PortalLot]:
        headers = {"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"}
        found: dict[str, PortalLot] = {}
        after: int | None = None
        async with httpx.AsyncClient(
            transport=self.transport, timeout=TIMEOUT, headers=headers
        ) as client:
            for _ in range(self.max_pages):
                variables: dict[str, Any] = {"filter": lots_filter(query), "limit": self.page_size}
                if after is not None:
                    variables["after"] = after
                body = await self._post(client, {"query": LOTS_QUERY, "variables": variables})
                data = body.get("data")
                page = data.get("Lots") if isinstance(data, dict) else None
                if not isinstance(page, list) or not page:
                    break
                ids = []
                for raw in page:
                    if not isinstance(raw, dict):
                        continue
                    if isinstance(raw.get("id"), int):
                        ids.append(raw["id"])
                    lot = parse_lot(raw)
                    if lot is not None:
                        found.setdefault(lot.external_id, lot)
                cursor = last_id(body, ids)
                if not has_next(body, len(page) >= self.page_size) or cursor in (None, after):
                    break
                after = cursor
            else:
                log.warning("tenders.source_truncated", pages=self.max_pages, found=len(found))
        return list(found.values())


def get_source() -> TenderSource | None:
    token = get_settings().goszakup_token.get_secret_value().strip()
    return GoszakupSource(token) if token else None
