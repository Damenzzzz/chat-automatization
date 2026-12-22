import json
from collections.abc import Callable

import httpx
import pytest

from app.mlclient import FAST_PAUSE, MLClient, MLError, RerankerDisabledError

Handler = Callable[[httpx.Request], httpx.Response]


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def _client(
    handler: Handler, clock: Clock | None = None, **kwargs: int
) -> tuple[MLClient, list[float]]:
    sleeps: list[float] = []

    async def sleep(delay: float) -> None:
        sleeps.append(delay)

    client = MLClient(
        "http://ml:8001",
        transport=httpx.MockTransport(handler),
        sleep=sleep,
        clock=clock or Clock(),
        **kwargs,
    )
    return client, sleeps


def _embed_ok(request: httpx.Request) -> httpx.Response:
    texts = json.loads(request.content)["texts"]
    return httpx.Response(200, json={"embeddings": [[0.1] * 1024 for _ in texts], "dim": 1024})


async def test_embed_batches_by_64() -> None:
    sizes: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert request.url.path == "/embed" and body["kind"] == "document"
        sizes.append(len(body["texts"]))
        return _embed_ok(request)

    client, _ = _client(handler)
    vectors = await client.embed([f"товар {i}" for i in range(150)], "document")

    assert sizes == [64, 64, 22]
    assert len(vectors) == 150 and len(vectors[0]) == 1024


async def test_retries_while_models_load() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) < 3:
            return httpx.Response(503, json={"detail": "models_loading"})
        return _embed_ok(request)

    client, sleeps = _client(handler)
    assert len(await client.embed(["пион"], "document")) == 1
    assert len(calls) == 3 and len(sleeps) == 2


async def test_query_gives_up_fast_and_is_cached() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) <= 2:
            return httpx.Response(503, json={"detail": "models_loading"})
        return _embed_ok(request)

    clock = Clock()
    client, sleeps = _client(handler, clock)
    with pytest.raises(MLError):
        await client.embed(["пион"], "query")
    assert len(calls) == 2 and len(sleeps) == 1

    clock.now += FAST_PAUSE
    first = await client.embed(["пион"], "query")
    assert await client.embed(["пион"], "query") == first
    assert len(calls) == 3


async def test_client_error_is_not_retried() -> None:
    client, sleeps = _client(lambda r: httpx.Response(413, json={"detail": "too_many_texts"}))
    with pytest.raises(MLError):
        await client.embed(["x"], "document")
    assert sleeps == []


async def test_gives_up_on_network_errors() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    client, sleeps = _client(handler, max_retries=2)
    with pytest.raises(MLError):
        await client.embed(["x"], "document")
    assert len(sleeps) == 2


async def test_wrong_dimension_is_rejected() -> None:
    client, _ = _client(lambda r: httpx.Response(200, json={"embeddings": [[0.1] * 768]}))
    with pytest.raises(MLError, match="1024"):
        await client.embed(["x"], "document")


async def test_rerank() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        return httpx.Response(200, json={"scores": [0.9, 0.1][: len(body["documents"])]})

    client, _ = _client(handler)
    assert await client.rerank("пионы", ["Пионы", "Колодки"]) == [0.9, 0.1]
    assert await client.rerank("пионы", []) == []


async def test_search_call_pauses_after_failure_and_recovers() -> None:
    calls: list[str] = []
    down = True

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if down:
            return httpx.Response(503, json={"detail": "models_loading"})
        if request.url.path == "/embed":
            return _embed_ok(request)
        return httpx.Response(200, json={"scores": [0.5]})

    clock = Clock()
    client, _ = _client(handler, clock)
    with pytest.raises(MLError):
        await client.rerank("пионы", ["Пионы"])
    assert calls == ["/rerank", "/rerank"]

    with pytest.raises(MLError, match="пауза"):
        await client.rerank("розы", ["Розы"])
    assert len(calls) == 2

    down = False
    assert len(await client.embed(["пион"], "query")) == 1
    assert len(await client.embed(["пион", "роза"], "document")) == 2

    clock.now += FAST_PAUSE
    assert await client.rerank("розы", ["Розы"]) == [0.5]
    assert await client.rerank("розы", ["Розы"]) == [0.5]
    assert calls.count("/rerank") == 4


async def test_search_timeout_is_not_retried() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.ReadTimeout("slow")

    client, sleeps = _client(handler)
    with pytest.raises(MLError):
        await client.rerank("пионы", ["Пионы"])
    assert len(calls) == 1 and sleeps == []

    with pytest.raises(MLError, match="пауза"):
        await client.rerank("пионы", ["Пионы"])
    assert len(calls) == 1


async def test_document_timeout_is_still_retried() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.ReadTimeout("slow")
        return _embed_ok(request)

    client, sleeps = _client(handler)
    assert len(await client.embed(["пион", "роза"], "document")) == 2
    assert len(calls) == 2 and len(sleeps) == 1


async def test_client_error_does_not_pause_search() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(413, json={"detail": "too_many_texts"})
        return httpx.Response(200, json={"scores": [0.5]})

    client, _ = _client(handler)
    with pytest.raises(MLError):
        await client.rerank("пионы", ["Пионы"])
    assert await client.rerank("пионы", ["Пионы"]) == [0.5]


async def test_disabled_reranker_is_cached_without_retry_or_pause() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path == "/embed":
            return _embed_ok(request)
        return httpx.Response(503, json={"detail": "reranker_disabled"})

    clock = Clock()
    client, sleeps = _client(handler, clock)
    with pytest.raises(RerankerDisabledError):
        await client.rerank("пионы", ["Пионы"])
    clock.now += FAST_PAUSE + 1
    with pytest.raises(RerankerDisabledError):
        await client.rerank("розы", ["Розы"])
    assert len(await client.embed(["пионы"], "query")) == 1
    assert calls == ["/rerank", "/embed"]
    assert sleeps == []


async def test_transcribe_timeout_is_not_retried() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.ReadTimeout("slow")

    client, sleeps = _client(handler)
    with pytest.raises(MLError):
        await client.transcribe(b"ogg", "audio/ogg")
    assert len(calls) == 1 and sleeps == []


async def test_transcribe_retries_while_models_load() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(503, json={"detail": "models_loading"})
        return httpx.Response(200, json={"text": "пионы", "language": "ru"})

    client, sleeps = _client(handler)
    assert (await client.transcribe(b"ogg", "audio/ogg")).text == "пионы"
    assert len(calls) == 2 and len(sleeps) == 1
