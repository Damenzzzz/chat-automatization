import asyncio
import codecs
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urldefrag, urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import httpx

from app.assemble.page import ParsedPage, parse_html
from app.integrations.transport import UnsafeWebhookUrlError, pinned_request, resolve_target

USER_AGENT = "SatushyBot/1.0"
ROBOTS_AGENT = "SatushyBot"
HTML_TYPES = ("text/html", "application/xhtml+xml")
TEXT_TYPES = ("text/plain",)
XML_TYPES = ("application/xml", "text/xml")
REDIRECTS = {301, 302, 303, 307, 308}
CHARSET = re.compile(rb"""<meta[^>]+charset\s*=\s*["']?([\w-]+)""", re.IGNORECASE)
LOC = re.compile(r"<loc>\s*([^<\s]+)\s*</loc>", re.IGNORECASE)
SLOW_CHARSETS = {"punycode", "idna"}
SKIP_EXT = re.compile(
    r"\.(?:jpe?g|png|gif|webp|svg|ico|pdf|zip|rar|docx?|xlsx?|mp4|mp3|css|js|json|xml)$",
    re.IGNORECASE,
)

TOPICS: dict[str, tuple[str, ...]] = {
    "delivery": ("dostavk", "delivery", "shipping", "доставк", "жеткіз", "zhetkiz", "jetkiz"),
    "payment": ("oplat", "payment", "pay", "оплат", "төлем", "tolem"),
    "contacts": ("kontakt", "contact", "контакт", "байланыс", "baylanys", "address", "адрес"),
    "about": ("o-nas", "onas", "about", "о нас", "о компании", "біз туралы", "company"),
    "faq": ("faq", "vopros", "вопрос", "сұрақ", "suraq", "help", "помощь"),
    "returns": ("vozvrat", "return", "возврат", "обмен", "қайтару", "warranty", "гарант"),
    "catalog": ("catalog", "katalog", "каталог", "shop", "product", "tovar", "товар", "тауар"),
}


class SiteError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Limits:
    pages: int = 8
    page_bytes: int = 1_500_000
    aux_bytes: int = 1_000_000
    total_seconds: float = 45.0
    request_seconds: float = 10.0
    redirects: int = 3
    sitemap_urls: int = 500


@dataclass
class SitePage:
    url: str
    page: ParsedPage


@dataclass
class SiteRead:
    url: str
    pages: list[SitePage] = field(default_factory=list)


@dataclass
class _Fetched:
    url: str
    content_type: str
    body: bytes
    status: int


Progress = Callable[[int, int], Awaitable[None]]


def site_key(host: str) -> str:
    host = host.lower().rstrip(".")
    return host.removeprefix("www.")


def start_url(value: str) -> str:
    text = value.strip()
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", text):
        text = "https://" + text
    return text


async def _resolve(url: str) -> tuple[httpx.URL, str]:
    try:
        return await resolve_target(url, schemes=("http", "https"), ports=(80, 443))
    except UnsafeWebhookUrlError as exc:
        raise SiteError(str(exc).replace("webhook_url_", "site_url_")) from None


async def check_url(value: str) -> str:
    url = start_url(value)
    await _resolve(url)
    return url


def topic_score(url: str, anchor: str) -> tuple[int, str | None]:
    path = urlsplit(url).path.lower()
    words = f"{path} {anchor.lower()}"
    for index, (topic, keys) in enumerate(TOPICS.items()):
        if any(key in words for key in keys):
            return len(TOPICS) - index, topic
    return 0, None


def _decode(body: bytes, content_type: str) -> str:
    charset = None
    if header := re.search(r"charset=([\w-]+)", content_type, re.IGNORECASE):
        charset = header.group(1)
    elif meta := CHARSET.search(body[:4096]):
        charset = meta.group(1).decode("ascii", "ignore")
    try:
        name = codecs.lookup(charset or "utf-8").name
        return body.decode("utf-8" if name in SLOW_CHARSETS else name, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


class SiteReader:
    def __init__(
        self,
        *,
        limits: Limits | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limits = limits or Limits()
        self.transport = transport
        self.clock = clock
        self.deadline = 0.0
        self.site = ""
        self.robots: RobotFileParser | None = None
        self.fetches = 0

    def _same_site(self, url: str) -> bool:
        parts = urlsplit(url)
        return (
            parts.scheme in ("http", "https")
            and bool(parts.hostname)
            and site_key(parts.hostname or "") == self.site
            and parts.port in (None, 80, 443)
        )

    def _left(self) -> float:
        return self.deadline - self.clock()

    def _allowed(self, url: str) -> bool:
        return self.robots is None or self.robots.can_fetch(ROBOTS_AGENT, url)

    async def _get(self, url: str, types: tuple[str, ...], max_bytes: int) -> _Fetched | None:
        current = url
        for _ in range(self.limits.redirects + 1):
            if not self._same_site(current):
                raise SiteError("site_other_host")
            left = self._left()
            if left <= 0:
                raise TimeoutError
            original, ip = await _resolve(current)
            timeout = min(self.limits.request_seconds, left)
            request = pinned_request(
                "GET",
                original,
                ip,
                timeout=timeout,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": ", ".join(types),
                    "Accept-Encoding": "identity",
                },
            )
            self.fetches += 1
            async with asyncio.timeout(timeout):
                async with self.transport or httpx.AsyncHTTPTransport(
                    trust_env=False
                ) as connection:
                    response = await connection.handle_async_request(request)
                    try:
                        if response.status_code in REDIRECTS:
                            location = response.headers.get("location")
                            if not location:
                                return None
                            current = urldefrag(urljoin(current, location)).url
                            continue
                        content_type = response.headers.get("content-type", "").lower()
                        if response.status_code != 200 or not content_type.startswith(types):
                            return _Fetched(current, content_type, b"", response.status_code)
                        body = await _read(response, max_bytes)
                        return _Fetched(current, content_type, body, 200)
                    finally:
                        await response.aclose()
        raise SiteError("site_redirects")

    async def _robots(self, base: str) -> None:
        robots = RobotFileParser()
        try:
            url = urljoin(base, "/robots.txt")
            fetched = await self._get(url, TEXT_TYPES, self.limits.aux_bytes)
        except (SiteError, TimeoutError, httpx.HTTPError, OSError):
            fetched = None
        if fetched is not None and fetched.status in (401, 403):
            robots.parse(["User-agent: *", "Disallow: /"])
        elif fetched is not None and fetched.status == 200:
            robots.parse(_decode(fetched.body, fetched.content_type).splitlines())
        else:
            robots.parse([])
        self.robots = robots

    async def _sitemap(self, base: str) -> list[str]:
        sitemaps = list(self.robots.site_maps() or []) if self.robots else []
        queue = [u for u in sitemaps if self._same_site(u)][:2] or [urljoin(base, "/sitemap.xml")]
        found: list[str] = []
        read = 0
        while queue and read < 3 and len(found) < self.limits.sitemap_urls:
            url = queue.pop(0)
            read += 1
            try:
                fetched = await self._get(url, XML_TYPES + TEXT_TYPES, self.limits.aux_bytes)
            except (SiteError, httpx.HTTPError, OSError):
                continue
            if fetched is None or fetched.status != 200:
                continue
            text = _decode(fetched.body, fetched.content_type)
            for loc in LOC.findall(text):
                if not self._same_site(loc):
                    continue
                if loc.lower().endswith(".xml") or "<sitemapindex" in text[:2000].lower():
                    queue.append(loc)
                else:
                    found.append(loc)
        return found[: self.limits.sitemap_urls]

    async def _page(self, url: str) -> SitePage | None:
        if not self._allowed(url):
            return None
        fetched = await self._get(url, HTML_TYPES, self.limits.page_bytes)
        if fetched is None or fetched.status != 200 or not fetched.body:
            return None
        return SitePage(fetched.url, parse_html(_decode(fetched.body, fetched.content_type)))

    async def read(self, value: str, progress: Progress | None = None) -> SiteRead:
        url = start_url(value)
        await _resolve(url)
        host = urlsplit(url).hostname or ""
        self.site = site_key(host)
        self.deadline = self.clock() + self.limits.total_seconds
        base = f"{urlsplit(url).scheme}://{urlsplit(url).netloc}/"

        await self._robots(base)
        if not self._allowed(url):
            raise SiteError("site_robots_denied")
        try:
            home = await self._page(url)
        except (TimeoutError, httpx.HTTPError, OSError):
            home = None
        if home is None:
            raise SiteError("site_unavailable")
        result = SiteRead(url=home.url, pages=[home])
        if progress:
            await progress(1, self.limits.pages)

        try:
            candidates = self._candidates(home, await self._sitemap(base))
            seen = {_key(home.url), _key(url)}
            for link in candidates:
                if len(result.pages) >= self.limits.pages or self._left() <= 0:
                    break
                if _key(link) in seen:
                    continue
                seen.add(_key(link))
                try:
                    page = await self._page(link)
                except TimeoutError:
                    if self._left() <= 0:
                        break
                    continue
                except (SiteError, httpx.HTTPError, OSError):
                    continue
                if page is None or _key(page.url) in {_key(p.url) for p in result.pages}:
                    continue
                result.pages.append(page)
                if progress:
                    await progress(len(result.pages), self.limits.pages)
        except TimeoutError:
            pass
        return result

    def _candidates(self, home: SitePage, sitemap: list[str]) -> list[str]:
        scored: dict[str, tuple[int, str | None]] = {}
        links = [(urljoin(home.url, href), text) for href, text in home.page.links]
        links += [(loc, "") for loc in sitemap]
        for raw, anchor in links:
            link = urldefrag(raw).url
            if not self._same_site(link) or SKIP_EXT.search(urlsplit(link).path):
                continue
            score, topic = topic_score(link, anchor)
            if score and score > scored.get(link, (0, None))[0]:
                scored[link] = (score, topic)
        picked: list[str] = []
        topics_taken: dict[str | None, int] = {}
        for link, (_, topic) in sorted(scored.items(), key=lambda item: -item[1][0]):
            if topics_taken.get(topic, 0) >= 2:
                continue
            topics_taken[topic] = topics_taken.get(topic, 0) + 1
            picked.append(link)
        return picked


def _key(url: str) -> str:
    parts = urlsplit(url)
    path = parts.path.rstrip("/") or "/"
    return f"{site_key(parts.hostname or '')}{path}?{parts.query}"


async def _read(response: httpx.Response, max_bytes: int) -> bytes:
    stream: Any = response.stream
    chunks: list[bytes] = []
    size = 0
    if not isinstance(stream, httpx.AsyncByteStream):
        return b""
    async for chunk in stream:
        take = chunk[: max_bytes - size]
        chunks.append(take)
        size += len(take)
        if size >= max_bytes:
            break
    return b"".join(chunks)
