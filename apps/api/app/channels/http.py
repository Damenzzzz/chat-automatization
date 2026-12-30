import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
from fastapi import HTTPException, Request, status
from starlette.datastructures import FormData
from starlette.types import Message

from app.channels.types import ChannelError
from app.core.images import PHOTO_MAX_BYTES

Sleep = Callable[[float], Awaitable[None]]
MAX_RETRY_AFTER = 10.0
MAX_WEBHOOK_BODY = 2 * 1024 * 1024
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MEDIA_LIMITS = {"audio": MAX_AUDIO_BYTES, "image": PHOTO_MAX_BYTES}


class ChannelHttp:
    """Ошибки без URL и заголовков: в них токены каналов."""

    def __init__(
        self,
        service: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Sleep = asyncio.sleep,
        timeout: float = 30.0,
        max_retries: int = 2,
    ) -> None:
        self.service = service
        self.transport = transport
        self.sleep = sleep
        self.timeout = timeout
        self.max_retries = max_retries
        self._http: httpx.AsyncClient | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    def _client(self) -> httpx.AsyncClient:
        loop = asyncio.get_running_loop()
        if self._http is None or self._http.is_closed or self._loop is not loop:
            self._http = httpx.AsyncClient(
                timeout=self.timeout, transport=self.transport, follow_redirects=True
            )
            self._loop = loop
        return self._http

    async def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        http = self._client()
        for attempt in range(self.max_retries + 1):
            last = attempt == self.max_retries
            try:
                response = await http.request(method, url, **kwargs)
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
                if last:
                    raise ChannelError(f"{self.service}: сеть недоступна") from None
                await self.sleep(0.5 * 2**attempt)
                continue
            except httpx.HTTPError as exc:
                kind = type(exc).__name__
                raise ChannelError(f"{self.service}: запрос не выполнен ({kind})") from None
            if last or (response.status_code != 429 and response.status_code < 500):
                return response
            await self.sleep(self._delay(response, attempt))
        raise AssertionError("unreachable")

    def _delay(self, response: httpx.Response, attempt: int) -> float:
        try:
            value = float(response.headers.get("retry-after", ""))
        except ValueError:
            value = 0.5 * 2**attempt
        return min(MAX_RETRY_AFTER, value)

    async def download(
        self, url: str, *, headers: dict[str, str] | None = None, limit: int = MAX_AUDIO_BYTES
    ) -> bytes:
        chunks: list[bytes] = []
        size = 0
        try:
            async with self._client().stream("GET", url, headers=headers) as response:
                if response.status_code != 200:
                    raise ChannelError(
                        f"{self.service}: файл не скачан (HTTP {response.status_code})"
                    )
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > limit:
                        raise ChannelError(f"{self.service}: файл слишком большой")
                    chunks.append(chunk)
        except httpx.HTTPError as exc:
            kind = type(exc).__name__
            raise ChannelError(f"{self.service}: файл не скачан ({kind})") from None
        return b"".join(chunks)


async def read_form(request: Request, limit: int) -> FormData:
    """Форма с файлом: размер считается по мере чтения, заголовку Content-Length не верим."""
    size = 0

    async def receive() -> Message:
        nonlocal size
        message = await request.receive()
        size += len(message.get("body", b""))
        if size > limit:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "body_too_large")
        return message

    return await Request(request.scope, receive).form(max_files=1, max_fields=5)


async def read_body(request: Request, limit: int = MAX_WEBHOOK_BODY) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > limit:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "body_too_large")
    return bytes(body)
