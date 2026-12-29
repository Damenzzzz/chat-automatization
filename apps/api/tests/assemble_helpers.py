import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest

PUBLIC = {"shop.kz": "93.184.216.34", "www.shop.kz": "93.184.216.34", "other.kz": "93.184.216.35"}
PRIVATE = {"intranet.shop.kz": "10.0.0.5", "local.kz": "127.0.0.1"}

Handler = Callable[[httpx.Request], httpx.Response]


def html(body: str, *, title: str = "Магазин") -> httpx.Response:
    page = f"<html><head><title>{title}</title></head><body>{body}</body></html>"
    return httpx.Response(200, headers={"content-type": "text/html; charset=utf-8"}, text=page)


@dataclass
class FakeSite:
    pages: dict[str, httpx.Response | Handler] = field(default_factory=dict)
    seen: list[str] = field(default_factory=list)
    agents: set[str] = field(default_factory=set)

    def handle(self, request: httpx.Request) -> httpx.Response:
        host = request.headers["host"]
        path = request.url.raw_path.decode()
        self.seen.append(f"{host}{path}")
        self.agents.add(request.headers.get("user-agent", ""))
        target = self.pages.get(f"{host}{path}")
        if target is None:
            return httpx.Response(404, headers={"content-type": "text/html"}, text="нет")
        return target(request) if callable(target) else target

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle)


def fake_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    table = {**PUBLIC, **PRIVATE}
    loop = asyncio.get_running_loop()
    original = loop.getaddrinfo

    async def lookup(host: str, port: int, **kwargs: Any) -> Any:
        if host in ("localhost", "127.0.0.1"):
            return await original(host, port, **kwargs)
        if host not in table:
            raise OSError("no such host")
        return [(2, 1, 6, "", (table[host], port))]

    monkeypatch.setattr(loop, "getaddrinfo", lookup)
