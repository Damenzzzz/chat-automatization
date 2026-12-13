import asyncio
import threading
import time
from typing import Any

import httpx
import pytest

from app.config import Settings
from app.hub import ModelHub
from app.main import create_app
from app.models.base import Embedder, Kind, Reranker
from app.models.fake import FakeEmbedder, FakeReranker


class CountingEmbedder:
    def __init__(
        self,
        inner: Embedder | None = None,
        *,
        delay_s: float = 0.0,
        fail_passes: set[int] | None = None,
        first_pass_gate: tuple[threading.Event, threading.Event] | None = None,
    ) -> None:
        self._inner = inner or FakeEmbedder()
        self.name = self._inner.name
        self.dim = self._inner.dim
        self.delay_s = delay_s
        self.fail_passes = fail_passes or set()
        self.first_pass_gate = first_pass_gate
        self.calls: list[tuple[Kind, list[str]]] = []

    def encode(self, texts: list[str], kind: Kind) -> list[list[float]]:
        call_no = len(self.calls) + 1
        self.calls.append((kind, list(texts)))
        if call_no == 1 and self.first_pass_gate is not None:
            started, release = self.first_pass_gate
            started.set()
            release.wait(timeout=5.0)
        if self.delay_s > 0:
            time.sleep(self.delay_s)
        if call_no in self.fail_passes:
            raise RuntimeError(f"ошибка модели на проходе {call_no}")
        return self._inner.encode(texts, kind)


class CountingReranker:
    def __init__(
        self,
        inner: Reranker | None = None,
        *,
        delay_s: float = 0.0,
        first_pass_gate: tuple[threading.Event, threading.Event] | None = None,
    ) -> None:
        self._inner = inner or FakeReranker()
        self.name = self._inner.name
        self.delay_s = delay_s
        self.first_pass_gate = first_pass_gate
        self.calls: list[list[tuple[str, str]]] = []

    def score(self, query: str, documents: list[str]) -> list[float]:
        return self.score_pairs([(query, doc) for doc in documents])

    def score_pairs(self, pairs: list[tuple[str, str]]) -> list[float]:
        call_no = len(self.calls) + 1
        self.calls.append(list(pairs))
        if call_no == 1 and self.first_pass_gate is not None:
            started, release = self.first_pass_gate
            started.set()
            release.wait(timeout=5.0)
        if self.delay_s > 0:
            time.sleep(self.delay_s)
        return self._inner.score_pairs(pairs)


def _fake_settings(**overrides: Any) -> Settings:
    return Settings(
        ml_embedder="fake",
        ml_reranker="fake",
        ml_asr="fake",
        **overrides,
    )


async def test_concurrent_embed_batches_and_preserves_vectors() -> None:
    hub = ModelHub(_fake_settings(ml_batch_window_ms=30.0, ml_batch_max_texts=64))
    await hub.load()
    counter = CountingEmbedder(hub.embedder)
    hub.embedder = counter
    reference = FakeEmbedder()

    payloads = [[f"товар-{i}-a", f"товар-{i}-b"] for i in range(6)]
    try:
        results = await asyncio.gather(*(hub.embed(texts, "document") for texts in payloads))
    finally:
        await hub.aclose()

    assert len(counter.calls) < len(payloads)
    for texts, actual in zip(payloads, results, strict=True):
        assert actual == reference.encode(texts, "document")


async def test_embed_merges_requests_arriving_while_model_busy() -> None:
    started = threading.Event()
    release = threading.Event()
    hub = ModelHub(_fake_settings(ml_batch_window_ms=5.0, ml_batch_max_texts=64))
    await hub.load()
    counter = CountingEmbedder(hub.embedder, first_pass_gate=(started, release))
    hub.embedder = counter
    reference = FakeEmbedder()

    try:
        first = asyncio.create_task(hub.embed(["первый"], "query"))
        await asyncio.to_thread(started.wait, 5.0)

        queued = [asyncio.create_task(hub.embed([f"запрос-{i}"], "query")) for i in range(5)]
        await asyncio.sleep(0.01)
        release.set()

        first_res = await first
        queued_res = await asyncio.gather(*queued)
    finally:
        release.set()
        await hub.aclose()

    assert len(counter.calls) == 2
    assert counter.calls[0] == ("query", ["первый"])
    assert len(counter.calls[1][1]) == 5
    assert first_res == reference.encode(["первый"], "query")
    for i, vec in enumerate(queued_res):
        assert vec == reference.encode([f"запрос-{i}"], "query")


async def test_embed_never_mixes_query_and_document() -> None:
    hub = ModelHub(_fake_settings(ml_batch_window_ms=30.0, ml_batch_max_texts=64))
    await hub.load()
    counter = CountingEmbedder(hub.embedder)
    hub.embedder = counter
    reference = FakeEmbedder()

    requests: list[tuple[Kind, list[str]]] = [
        ("query", ["пионы"]),
        ("document", ["букет пионов"]),
        ("query", ["розы"]),
        ("document", ["букет роз"]),
        ("query", ["тюльпаны"]),
    ]
    try:
        results = await asyncio.gather(*(hub.embed(texts, kind) for kind, texts in requests))
    finally:
        await hub.aclose()

    assert len(counter.calls) == 2
    assert {kind for kind, _ in counter.calls} == {"query", "document"}
    for (kind, texts), actual in zip(requests, results, strict=True):
        assert actual == reference.encode(texts, kind)


async def test_embed_respects_batch_max_texts() -> None:
    hub = ModelHub(_fake_settings(ml_batch_window_ms=30.0, ml_batch_max_texts=4))
    await hub.load()
    counter = CountingEmbedder(hub.embedder)
    hub.embedder = counter
    reference = FakeEmbedder()

    payloads = [[f"t{i}-0", f"t{i}-1"] for i in range(5)]
    try:
        results = await asyncio.gather(*(hub.embed(texts, "document") for texts in payloads))
    finally:
        await hub.aclose()

    assert len(counter.calls) == 3
    assert [len(texts) for _, texts in counter.calls] == [4, 4, 2]
    for texts, actual in zip(payloads, results, strict=True):
        assert actual == reference.encode(texts, "document")


async def test_embed_error_does_not_break_next_batch() -> None:
    hub = ModelHub(_fake_settings(ml_batch_window_ms=25.0, ml_batch_max_texts=64))
    await hub.load()
    counter = CountingEmbedder(hub.embedder, fail_passes={1})
    hub.embedder = counter
    reference = FakeEmbedder()

    try:
        failed = await asyncio.gather(
            hub.embed(["сломанный-1"], "query"),
            hub.embed(["сломанный-2"], "query"),
            return_exceptions=True,
        )
        assert len(failed) == 2
        assert all(isinstance(item, RuntimeError) for item in failed)

        recovered = await asyncio.gather(
            hub.embed(["живой-1"], "query"),
            hub.embed(["живой-2"], "query"),
        )
    finally:
        await hub.aclose()

    assert recovered[0] == reference.encode(["живой-1"], "query")
    assert recovered[1] == reference.encode(["живой-2"], "query")


async def test_embed_cancelled_request_does_not_break_others() -> None:
    started = threading.Event()
    release = threading.Event()
    hub = ModelHub(_fake_settings(ml_batch_window_ms=30.0, ml_batch_max_texts=64))
    await hub.load()
    counter = CountingEmbedder(hub.embedder, first_pass_gate=(started, release))
    hub.embedder = counter
    reference = FakeEmbedder()

    try:
        t_cancel_in_flight = asyncio.create_task(hub.embed(["отмена-в-работе"], "query"))
        t_keep_in_flight = asyncio.create_task(hub.embed(["оставить-в-работе"], "query"))
        await asyncio.to_thread(started.wait, 5.0)

        t_cancel_queued = asyncio.create_task(hub.embed(["отмена-в-очереди"], "query"))
        t_keep_queued = asyncio.create_task(hub.embed(["оставить-в-очереди"], "query"))
        await asyncio.sleep(0)

        t_cancel_in_flight.cancel()
        t_cancel_queued.cancel()
        with pytest.raises(asyncio.CancelledError):
            await t_cancel_in_flight
        with pytest.raises(asyncio.CancelledError):
            await t_cancel_queued

        release.set()
        assert await t_keep_in_flight == reference.encode(["оставить-в-работе"], "query")
        assert await t_keep_queued == reference.encode(["оставить-в-очереди"], "query")
    finally:
        release.set()
        await hub.aclose()

    assert counter.calls[1] == ("query", ["оставить-в-очереди"])


async def test_embed_window_zero_disables_batching() -> None:
    hub = ModelHub(_fake_settings(ml_batch_window_ms=0.0, ml_batch_max_texts=64))
    await hub.load()
    counter = CountingEmbedder(hub.embedder, delay_s=0.005)
    hub.embedder = counter
    reference = FakeEmbedder()

    payloads = [[f"текст-{i}"] for i in range(5)]
    try:
        results = await asyncio.gather(*(hub.embed(texts, "query") for texts in payloads))
    finally:
        await hub.aclose()

    assert len(counter.calls) == 5
    assert all(len(texts) == 1 for _, texts in counter.calls)
    for texts, actual in zip(payloads, results, strict=True):
        assert actual == reference.encode(texts, "query")


async def test_concurrent_rerank_batches_different_queries() -> None:
    hub = ModelHub(_fake_settings(ml_batch_window_ms=30.0, ml_batch_max_pairs=64))
    await hub.load()
    counter = CountingReranker(hub.reranker)
    hub.reranker = counter
    reference = FakeReranker()

    queries = [
        ("розовые пионы", ["Розовые пионы букет", "Тормозные колодки"]),
        ("красные розы", ["Букет красные розы", "Пионы"]),
        ("тюльпаны", ["Жёлтые тюльпаны", "Колодки"]),
    ]
    try:
        results = await asyncio.gather(*(hub.rerank(q, docs) for q, docs in queries))
    finally:
        await hub.aclose()

    assert len(counter.calls) < len(queries)
    for (q, docs), actual in zip(queries, results, strict=True):
        assert actual == reference.score(q, docs)


async def test_rerank_window_zero_disables_batching() -> None:
    hub = ModelHub(_fake_settings(ml_batch_window_ms=0.0, ml_batch_max_pairs=64))
    await hub.load()
    counter = CountingReranker(hub.reranker, delay_s=0.005)
    hub.reranker = counter

    try:
        await asyncio.gather(*(hub.rerank(f"q{i}", ["d1", "d2"]) for i in range(4)))
    finally:
        await hub.aclose()

    assert len(counter.calls) == 4


async def test_http_concurrent_embed_and_clean_lifespan_shutdown() -> None:
    app = create_app(_fake_settings(ml_batch_window_ms=30.0, ml_batch_max_texts=64))
    reference = FakeEmbedder()

    async with app.router.lifespan_context(app):
        await app.state.loader
        hub: ModelHub = app.state.hub
        counter = CountingEmbedder(hub.embedder)
        hub.embedder = counter

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            responses = await asyncio.gather(
                *(
                    client.post("/embed", json={"texts": [f"букет-{i}"], "kind": "query"})
                    for i in range(5)
                )
            )

        assert all(r.status_code == 200 for r in responses)
        assert len(counter.calls) < 5
        for i, r in enumerate(responses):
            assert r.json()["embeddings"] == reference.encode([f"букет-{i}"], "query")

    assert app.state.loader.done()
    assert app.state.hub._embed_batcher._worker is None
    assert app.state.hub._rerank_batcher._worker is None


async def test_health_reports_batching_stats_without_request_texts() -> None:
    app = create_app(_fake_settings(ml_batch_window_ms=30.0, ml_batch_max_texts=64))
    marker = "текст-покупателя-маркер"

    async with app.router.lifespan_context(app):
        await app.state.loader
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            initial = (await client.get("/health")).json()["batching"]
            assert initial == {
                "window_ms": 30.0,
                "embed": {
                    "passes": 0,
                    "requests": 0,
                    "items": 0,
                    "avg_batch_size": 0.0,
                    "avg_items": 0.0,
                },
                "rerank": {
                    "passes": 0,
                    "requests": 0,
                    "items": 0,
                    "avg_batch_size": 0.0,
                    "avg_items": 0.0,
                },
            }

            await asyncio.gather(
                *(
                    client.post(
                        "/embed",
                        json={"texts": [f"{marker}-{i}"], "kind": "query"},
                    )
                    for i in range(4)
                )
            )
            await asyncio.gather(
                *(
                    client.post(
                        "/rerank",
                        json={"query": f"{marker}-q{i}", "documents": ["d1", "d2"]},
                    )
                    for i in range(3)
                )
            )

            health_resp = await client.get("/health")
            assert marker not in health_resp.text
            stats = health_resp.json()["batching"]

            embed_stats = stats["embed"]
            assert embed_stats["requests"] == 4
            assert embed_stats["items"] == 4
            assert 1 <= embed_stats["passes"] < 4
            assert embed_stats["avg_batch_size"] == round(4 / embed_stats["passes"], 2)

            rerank_stats = stats["rerank"]
            assert rerank_stats["requests"] == 3
            assert rerank_stats["items"] == 6
            assert 1 <= rerank_stats["passes"] < 3
            assert rerank_stats["avg_batch_size"] == round(3 / rerank_stats["passes"], 2)


def test_default_limits_fit_one_model_pass() -> None:
    fields = Settings.model_fields
    assert fields["ml_batch_max_texts"].default == fields["ml_embed_batch_size"].default
    assert fields["ml_batch_max_pairs"].default == fields["ml_rerank_batch_size"].default
