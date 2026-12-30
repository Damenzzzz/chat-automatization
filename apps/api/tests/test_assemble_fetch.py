import asyncio

import httpx
import pytest

from app.assemble.fetch import Limits, SiteError, SiteReader, _decode, check_url
from app.assemble.page import parse_html
from tests.assemble_helpers import FakeSite, fake_dns, html

LINKS = (
    '<a href="/dostavka">Доставка</a> <a href="/oplata">Оплата</a>'
    ' <a href="https://shop.kz/kontakty">Контакты</a> <a href="/blog/1">Блог</a>'
    ' <a href="https://other.kz/delivery">Чужая доставка</a>'
)


@pytest.mark.parametrize(
    ("url", "code"),
    [
        ("http://127.0.0.1/", "site_url_private"),
        ("http://10.1.2.3", "site_url_private"),
        ("http://169.254.169.254/latest/meta-data", "site_url_private"),
        ("http://[::1]/", "site_url_private"),
        ("http://intranet.shop.kz/", "site_url_private"),
        ("http://local.kz/", "site_url_private"),
        ("https://shop.kz:8443/", "site_url_port"),
        ("ftp://shop.kz/", "site_url_scheme"),
        ("https://user@shop.kz/", "site_url_invalid"),
        ("https://nowhere.kz/", "site_url_dns"),
    ],
)
async def test_rejects_unsafe_start(monkeypatch: pytest.MonkeyPatch, url: str, code: str) -> None:
    fake_dns(monkeypatch)
    with pytest.raises(SiteError) as caught:
        await check_url(url)
    assert caught.value.code == code


async def test_adds_scheme(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    assert await check_url("  shop.kz ") == "https://shop.kz"


async def test_reads_home_and_topic_pages(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    site = FakeSite(
        {
            "shop.kz/": html(f"<h1>Цветы</h1>{LINKS}"),
            "shop.kz/dostavka": html("<p>Доставка по Алматы 2 000 ₸</p>"),
            "shop.kz/oplata": html("<p>Kaspi и наличные</p>"),
            "shop.kz/kontakty": html("<p>+7 701 111 22 33</p>"),
        }
    )
    read = await SiteReader(transport=site.transport()).read("https://shop.kz/")
    texts = [p.page.text for p in read.pages]
    assert texts[0].startswith("Цветы")
    assert any("2 000" in t for t in texts)
    assert "shop.kz/blog/1" not in site.seen
    assert all(not s.startswith("other.kz") for s in site.seen)
    assert site.agents == {"SatushyBot/1.0"}


async def test_redirect_to_internal_subdomain_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_dns(monkeypatch)
    site = FakeSite(
        {"shop.kz/": httpx.Response(302, headers={"location": "http://intranet.shop.kz/admin"})}
    )
    with pytest.raises(SiteError) as caught:
        await SiteReader(transport=site.transport()).read("https://shop.kz/")
    assert caught.value.code == "site_other_host"
    assert site.seen == ["shop.kz/robots.txt", "shop.kz/"]


async def test_same_site_redirect_to_private_dns_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def lookup(host: str, port: int, **kwargs: object) -> list[tuple[object, ...]]:
        address = "10.0.0.9" if host == "www.shop.kz" else "93.184.216.34"
        return [(2, 1, 6, "", (address, port))]

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", lookup)
    site = FakeSite({"shop.kz/": httpx.Response(302, headers={"location": "https://www.shop.kz/"})})
    with pytest.raises(SiteError) as caught:
        await SiteReader(transport=site.transport()).read("https://shop.kz/")
    assert caught.value.code == "site_url_private"
    assert not any(s.startswith("www.shop.kz") for s in site.seen)


async def test_redirect_to_ip_literal_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    site = FakeSite({"shop.kz/": httpx.Response(301, headers={"location": "http://10.0.0.1/"})})
    with pytest.raises(SiteError):
        await SiteReader(transport=site.transport()).read("https://shop.kz/")
    assert all("10.0.0.1" not in s for s in site.seen)


async def test_redirect_to_other_host_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    site = FakeSite({"shop.kz/": httpx.Response(302, headers={"location": "https://other.kz/"})})
    with pytest.raises(SiteError) as caught:
        await SiteReader(transport=site.transport()).read("https://shop.kz/")
    assert caught.value.code == "site_other_host"
    assert not any(s.startswith("other.kz") for s in site.seen)


async def test_www_redirect_is_followed(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    site = FakeSite(
        {
            "shop.kz/": httpx.Response(301, headers={"location": "https://www.shop.kz/"}),
            "www.shop.kz/": html("<p>Главная</p>"),
        }
    )
    read = await SiteReader(transport=site.transport()).read("shop.kz")
    assert read.url == "https://www.shop.kz/"


async def test_too_many_redirects(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    pages = {
        f"shop.kz/{i}": httpx.Response(302, headers={"location": f"/{i + 1}"}) for i in range(6)
    }
    site = FakeSite(dict(pages))
    with pytest.raises(SiteError) as caught:
        await SiteReader(transport=site.transport()).read("https://shop.kz/0")
    assert caught.value.code == "site_redirects"
    assert len([s for s in site.seen if s != "shop.kz/robots.txt"]) == 4


async def test_page_limit_and_size_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    links = "".join(f'<a href="/dostavka-{i}">Доставка {i}</a>' for i in range(20))
    links += "".join(f'<a href="/faq-{i}">Вопросы {i}</a>' for i in range(20))
    pages: dict[str, httpx.Response] = {"shop.kz/": html(links)}
    for i in range(20):
        pages[f"shop.kz/dostavka-{i}"] = html("<p>" + "а" * 50_000 + "</p>")
        pages[f"shop.kz/faq-{i}"] = html("<p>Вопрос</p>")
    site = FakeSite(dict(pages))
    limits = Limits(pages=3, page_bytes=10_000)
    read = await SiteReader(limits=limits, transport=site.transport()).read("https://shop.kz/")
    assert len(read.pages) == 3
    assert all(len(p.page.text) <= 10_000 for p in read.pages)
    assert len([s for s in site.seen if "dostavka" in s or "faq" in s]) == 2


async def test_only_html_pages(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    pdf = httpx.Response(200, headers={"content-type": "application/pdf"}, content=b"%PDF")
    site = FakeSite({"shop.kz/": pdf})
    with pytest.raises(SiteError) as caught:
        await SiteReader(transport=site.transport()).read("https://shop.kz/")
    assert caught.value.code == "site_unavailable"


async def test_robots_disallow(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    robots = httpx.Response(
        200,
        headers={"content-type": "text/plain"},
        text="User-agent: SatushyBot\nDisallow: /oplata\n\nUser-agent: *\nAllow: /",
    )
    site = FakeSite(
        {
            "shop.kz/robots.txt": robots,
            "shop.kz/": html(LINKS),
            "shop.kz/dostavka": html("<p>Доставка</p>"),
            "shop.kz/oplata": html("<p>Оплата</p>"),
        }
    )
    await SiteReader(transport=site.transport()).read("https://shop.kz/")
    assert "shop.kz/dostavka" in site.seen
    assert "shop.kz/oplata" not in site.seen


async def test_robots_disallow_all(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    robots = httpx.Response(
        200, headers={"content-type": "text/plain"}, text="User-agent: *\nDisallow: /"
    )
    site = FakeSite({"shop.kz/robots.txt": robots, "shop.kz/": html("<p>Главная</p>")})
    with pytest.raises(SiteError) as caught:
        await SiteReader(transport=site.transport()).read("https://shop.kz/")
    assert caught.value.code == "site_robots_denied"
    assert site.seen == ["shop.kz/robots.txt"]


async def test_sitemap_links_are_used(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)
    sitemap = httpx.Response(
        200,
        headers={"content-type": "application/xml"},
        text="<urlset><url><loc>https://shop.kz/faq</loc></url>"
        "<url><loc>https://other.kz/faq</loc></url></urlset>",
    )
    site = FakeSite(
        {
            "shop.kz/sitemap.xml": sitemap,
            "shop.kz/": html("<p>Главная</p>"),
            "shop.kz/faq": html("<p>Частые вопросы</p>"),
        }
    )
    read = await SiteReader(transport=site.transport()).read("https://shop.kz/")
    assert [p.url for p in read.pages] == ["https://shop.kz/", "https://shop.kz/faq"]


async def test_total_time_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dns(monkeypatch)

    async def slow(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(1)
        return html("<p>Медленно</p>")

    site = FakeSite({"shop.kz/": html(LINKS)})
    for path in ("dostavka", "oplata", "kontakty"):
        site.pages[f"shop.kz/{path}"] = slow  # type: ignore[assignment]

    async def handle(request: httpx.Request) -> httpx.Response:
        result = site.handle(request)
        return await result if asyncio.iscoroutine(result) else result

    limits = Limits(total_seconds=0.3, request_seconds=0.2)
    reader = SiteReader(limits=limits, transport=httpx.MockTransport(handle))
    read = await asyncio.wait_for(reader.read("https://shop.kz/"), 2)
    assert len(read.pages) == 1


def test_parse_html_skips_scripts_and_reads_jsonld() -> None:
    page = parse_html(
        "<html><head><title>Пион</title><meta name='description' content='Цветы'>"
        "<script>var secret = 1;</script>"
        '<script type="application/ld+json">{"@graph":[{"@type":"Product","name":"Роза"}]}'
        "</script></head><body><style>.a{}</style><p>Букеты</p><a href='/x'>Ссылка</a>"
        "</body></html>"
    )
    assert page.title == "Пион"
    assert page.description == "Цветы"
    assert "secret" not in page.text
    assert page.text.startswith("Букеты")
    assert page.links == [("/x", "Ссылка")]
    assert page.jsonld == [{"@type": "Product", "name": "Роза"}]


def test_slow_charset_from_site_is_ignored() -> None:
    """punycode разбирается за квадрат длины: страница на 1,5 МБ вешала воркер на минуты."""
    page = "<p>Пионы</p>".encode() + b"-" + b"zz9" * 5000
    for charset in ("punycode", "Punycode", "idna"):
        assert _decode(page, f"text/html; charset={charset}").startswith("<p>Пионы</p>")
    assert _decode("Пионы".encode("cp1251"), "text/html; charset=windows-1251") == "Пионы"
