import asyncio
import hashlib
import hmac
import secrets
import uuid
from collections.abc import AsyncIterator

import httpx
import pytest

from app.core.config import get_settings
from app.integrations.transport import (
    UnsafeWebhookUrlError,
    post_webhook,
    resolve_target,
    signature,
)


@pytest.mark.parametrize(
    "host",
    [
        "127.0.0.1",
        "10.0.0.1",
        "172.16.0.1",
        "192.168.0.1",
        "169.254.1.1",
        "100.64.0.1",
        "224.0.0.1",
        "240.1.1.1",
        "192.0.2.1",
        "169.254.169.254",
        "168.63.129.16",
        "[::]",
        "[::1]",
        "[fc00::1]",
        "[fe80::1]",
        "[fec0::1]",
        "[ff02::1]",
        "[2001:db8::1]",
        "[fd00:ec2::254]",
        "[::ffff:169.254.169.254]",
        "[::ffff:100.64.0.1]",
        "[64:ff9b::a00:1]",
        "[2002:a00:1::]",
    ],
)
async def test_unsafe_ip(host: str) -> None:
    with pytest.raises(UnsafeWebhookUrlError, match="webhook_url_private"):
        await resolve_target(f"https://{host}")


@pytest.mark.parametrize(
    ("url", "reason"),
    [
        ("https://user@example.com", "invalid"),
        ("https://example.com/#ref", "invalid"),
        ("https://example.com:0", "port"),
        ("https://example.com:22", "port"),
        ("https://example.com:65536", "port"),
        ("ftp://example.com:443", "scheme"),
    ],
)
async def test_bad_url(url: str, reason: str) -> None:
    with pytest.raises(UnsafeWebhookUrlError, match=f"webhook_url_{reason}"):
        await resolve_target(url)


async def test_http_opt_in(monkeypatch: pytest.MonkeyPatch) -> None:
    url = "http://1.1.1.1:8080"
    with pytest.raises(UnsafeWebhookUrlError, match="webhook_url_scheme"):
        await resolve_target(url)
    settings = get_settings()
    monkeypatch.setattr(settings, "lead_webhook_allow_http", True)
    assert (await resolve_target(url))[1] == "1.1.1.1"
    with pytest.raises(UnsafeWebhookUrlError, match="webhook_url_port"):
        await resolve_target("http://1.1.1.1")
    monkeypatch.setattr(settings, "env", "prod")
    with pytest.raises(UnsafeWebhookUrlError, match="webhook_url_scheme"):
        await resolve_target(url)


async def test_custom_schemes_and_ports() -> None:
    async def site(url: str) -> str:
        return (await resolve_target(url, schemes=("http", "https"), ports=(80, 443)))[1]

    assert await site("http://1.1.1.1") == "1.1.1.1"
    assert await site("https://1.1.1.1/") == "1.1.1.1"
    with pytest.raises(UnsafeWebhookUrlError, match="webhook_url_port"):
        await site("http://1.1.1.1:8080")
    with pytest.raises(UnsafeWebhookUrlError, match="webhook_url_private"):
        await site("http://10.0.0.1")


async def test_reject_mixed_dns_answers(monkeypatch: pytest.MonkeyPatch) -> None:
    async def lookup(*args: object, **kwargs: object) -> list[tuple[object, ...]]:
        return [(2, 1, 6, "", ("1.1.1.1", 443)), (30, 1, 6, "", ("::1", 443, 0, 0))]

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", lookup)
    with pytest.raises(UnsafeWebhookUrlError, match="webhook_url_private"):
        await resolve_target("https://example.com")


class UnreadableBody(httpx.AsyncByteStream):
    async def __aiter__(self) -> AsyncIterator[bytes]:
        pytest.fail("response body was read")
        yield b""


async def test_pin_ip_and_ignore_redirect(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = 0
    delivery_id = uuid.uuid4()
    secret = secrets.token_urlsafe(32)

    async def lookup(host: str, port: int, **kwargs: object) -> list[tuple[object, ...]]:
        assert (host, port) == ("example.com", 9443)
        return [(30, 1, 6, "", ("2606:4700::1111", port, 0, 0))]

    async def handle(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        assert str(request.url) == "https://[2606:4700::1111]:9443/hook?q=1"
        assert request.headers["Host"] == "example.com:9443"
        assert request.extensions["sni_hostname"] == "example.com"
        assert request.headers["X-Satushy-Delivery"] == str(delivery_id)
        assert request.headers["X-Satushy-Event"] == "ping"
        assert request.headers["X-Satushy-Timestamp"] == "123"
        assert request.headers["X-Satushy-Signature"] == signature(secret, "123", b"{}")
        return httpx.Response(302, headers={"Location": "/elsewhere"}, stream=UnreadableBody())

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", lookup)
    result = await post_webhook(
        "https://example.com:9443/hook?q=1",
        secret,
        "ping",
        delivery_id,
        "123",
        b"{}",
        transport=httpx.MockTransport(handle),
    )
    assert calls == 1
    assert (result.status_code, result.success, result.failure) == (
        302,
        False,
        "webhook_http_error",
    )


def test_signature() -> None:
    secret = secrets.token_urlsafe(32)
    body = '{"имя":"Алия"}'.encode()
    expected = hmac.new(secret.encode(), b"123." + body, hashlib.sha256).hexdigest()
    assert signature(secret, "123", body) == f"sha256={expected}"
