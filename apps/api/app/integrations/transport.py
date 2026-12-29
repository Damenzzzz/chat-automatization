import asyncio
import hmac
import ipaddress
import socket
import uuid
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

from app.core.config import get_settings

TIMEOUT = 5.0
AZURE_PLATFORM = ipaddress.ip_address("168.63.129.16")
IPV6_TRANSITION = tuple(
    ipaddress.IPv6Network(network)
    for network in ("64:ff9b::/96", "64:ff9b:1::/48", "2001::/32", "2002::/16")
)


class UnsafeWebhookUrlError(ValueError):
    pass


def is_public(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return is_public(address.ipv4_mapped)
        if address.is_site_local or any(address in network for network in IPV6_TRANSITION):
            return False
    return (
        address.is_global
        and not (address.is_multicast or address.is_reserved)
        and (address != AZURE_PLATFORM)
    )


async def resolve_target(
    value: str,
    *,
    schemes: Collection[str] | None = None,
    ports: Collection[int] | None = None,
) -> tuple[httpx.URL, str]:
    try:
        url = httpx.URL(value)
        parsed = urlsplit(value)
    except (httpx.InvalidURL, ValueError):
        raise UnsafeWebhookUrlError("webhook_url_invalid") from None
    if schemes is None:
        settings = get_settings()
        allow_http = settings.env != "prod" and settings.lead_webhook_allow_http
        schemes = ("https", "http") if allow_http else ("https",)
    if url.scheme not in schemes:
        raise UnsafeWebhookUrlError("webhook_url_scheme")
    if (
        not url.host
        or not parsed.netloc
        or parsed.username is not None
        or "#" in value
        or "%" in url.host
        or "\\" in value
        or any(char.isspace() or ord(char) < 32 for char in value)
    ):
        raise UnsafeWebhookUrlError("webhook_url_invalid")
    port = url.port if url.port is not None else (443 if url.scheme == "https" else 80)
    allowed = port in ports if ports is not None else port == 443 or 1024 <= port <= 65535
    if not allowed:
        raise UnsafeWebhookUrlError("webhook_url_port")

    try:
        literal = ipaddress.ip_address(url.host)
    except ValueError:
        try:
            async with asyncio.timeout(TIMEOUT):
                answers = await asyncio.get_running_loop().getaddrinfo(
                    url.raw_host.decode("ascii"), port, type=socket.SOCK_STREAM
                )
        except (OSError, TimeoutError):
            raise UnsafeWebhookUrlError("webhook_url_dns") from None
        addresses = [ipaddress.ip_address(answer[4][0]) for answer in answers]
    else:
        addresses = [literal]
    if not addresses:
        raise UnsafeWebhookUrlError("webhook_url_dns")
    if any(not is_public(address) for address in addresses):
        raise UnsafeWebhookUrlError("webhook_url_private")
    return url, str(addresses[0])


def pinned_request(
    method: str,
    original: httpx.URL,
    ip: str,
    *,
    timeout: float,
    headers: Mapping[str, str] | None = None,
    content: bytes | None = None,
) -> httpx.Request:
    return httpx.Request(
        method,
        original.copy_with(host=ip),
        headers={"Host": original.netloc.decode("ascii"), **(headers or {})},
        content=content,
        extensions={
            "sni_hostname": original.raw_host.decode("ascii").removesuffix("."),
            "timeout": httpx.Timeout(timeout).as_dict(),
        },
    )


def signature(secret: str, timestamp: str, body: bytes) -> str:
    digest = hmac.digest(secret.encode(), timestamp.encode() + b"." + body, "sha256")
    return f"sha256={digest.hex()}"


@dataclass(frozen=True)
class DeliveryResult:
    status_code: int | None
    failure: str | None

    @property
    def success(self) -> bool:
        return self.failure is None


async def post_webhook(
    url: str,
    secret: str,
    event: str,
    delivery_id: uuid.UUID,
    timestamp: str,
    body: bytes,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> DeliveryResult:
    try:
        async with asyncio.timeout(TIMEOUT):
            original, ip = await resolve_target(url)
            request = pinned_request(
                "POST",
                original,
                ip,
                timeout=TIMEOUT,
                headers={
                    "Content-Type": "application/json",
                    "X-Satushy-Event": event,
                    "X-Satushy-Delivery": str(delivery_id),
                    "X-Satushy-Timestamp": timestamp,
                    "X-Satushy-Signature": signature(secret, timestamp, body),
                },
                content=body,
            )
            async with transport or httpx.AsyncHTTPTransport(trust_env=False) as connection:
                response = await connection.handle_async_request(request)
                await response.aclose()
                return DeliveryResult(
                    response.status_code, None if response.is_success else "webhook_http_error"
                )
    except UnsafeWebhookUrlError as exc:
        return DeliveryResult(None, str(exc))
    except (TimeoutError, httpx.TimeoutException):
        return DeliveryResult(None, "webhook_timeout")
    except (httpx.TransportError, OSError):
        return DeliveryResult(None, "webhook_network")
