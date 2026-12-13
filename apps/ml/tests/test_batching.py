import asyncio
import threading
import time

import pytest

from app.batching import BatcherClosedError, MicroBatcher


async def test_merges_concurrent_requests_in_order() -> None:
    calls: list[tuple[str, list[str]]] = []

    def run(key: str, items: list[str]) -> list[str]:
        calls.append((key, list(items)))
        return [f"{key}:{item}" for item in items]

    batcher = MicroBatcher(run, window_ms=30.0, max_items=64)
    try:
        results = await asyncio.gather(
            batcher.submit("query", ["a", "b"]),
            batcher.submit("query", ["c"]),
            batcher.submit("query", ["d", "e", "f"]),
        )
    finally:
        await batcher.aclose()

    assert list(results) == [
        ["query:a", "query:b"],
        ["query:c"],
        ["query:d", "query:e", "query:f"],
    ]
    assert calls == [("query", ["a", "b", "c", "d", "e", "f"])]
    assert batcher.stats.snapshot() == {
        "passes": 1,
        "requests": 3,
        "items": 6,
        "avg_batch_size": 3.0,
        "avg_items": 6.0,
    }


async def test_separates_keys_without_starvation() -> None:
    calls: list[tuple[str, list[str]]] = []

    def run(key: str, items: list[str]) -> list[str]:
        calls.append((key, list(items)))
        return [f"{key}:{item}" for item in items]

    batcher = MicroBatcher(run, window_ms=30.0, max_items=64)
    try:
        results = await asyncio.gather(
            batcher.submit("query", ["q1"]),
            batcher.submit("document", ["d1"]),
            batcher.submit("query", ["q2"]),
            batcher.submit("document", ["d2"]),
        )
    finally:
        await batcher.aclose()

    assert list(results) == [["query:q1"], ["document:d1"], ["query:q2"], ["document:d2"]]
    assert calls == [("query", ["q1", "q2"]), ("document", ["d1", "d2"])]


async def test_splits_when_max_items_exceeded() -> None:
    calls: list[list[int]] = []

    def run(_key: None, items: list[int]) -> list[int]:
        calls.append(list(items))
        return [x * 10 for x in items]

    batcher = MicroBatcher(run, window_ms=30.0, max_items=4)
    try:
        results = await asyncio.gather(
            batcher.submit(None, [1, 2]),
            batcher.submit(None, [3, 4]),
            batcher.submit(None, [5, 6, 7]),
            batcher.submit(None, [8]),
        )
    finally:
        await batcher.aclose()

    assert list(results) == [[10, 20], [30, 40], [50, 60, 70], [80]]
    assert calls == [[1, 2, 3, 4], [5, 6, 7, 8]]


async def test_single_oversized_request_runs_alone() -> None:
    calls: list[list[int]] = []

    def run(_key: None, items: list[int]) -> list[int]:
        calls.append(list(items))
        return [x + 1 for x in items]

    batcher = MicroBatcher(run, window_ms=30.0, max_items=2)
    try:
        results = await asyncio.gather(
            batcher.submit(None, [1, 2, 3]),
            batcher.submit(None, [4]),
        )
    finally:
        await batcher.aclose()

    assert list(results) == [[2, 3, 4], [5]]
    assert calls == [[1, 2, 3], [4]]


async def test_window_zero_runs_one_pass_per_request() -> None:
    calls: list[list[str]] = []

    def run(_key: None, items: list[str]) -> list[str]:
        calls.append(list(items))
        time.sleep(0.005)
        return list(items)

    batcher = MicroBatcher(run, window_ms=0.0, max_items=64)
    try:
        results = await asyncio.gather(*(batcher.submit(None, [f"t{i}"]) for i in range(5)))
    finally:
        await batcher.aclose()

    assert results == [[f"t{i}"] for i in range(5)]
    assert len(calls) == 5
    assert batcher.stats.passes == 5
    assert batcher.stats.requests == 5
    assert batcher.stats.snapshot()["avg_batch_size"] == 1.0


async def test_error_fails_only_current_batch() -> None:
    attempt = 0

    def run(_key: None, items: list[str]) -> list[str]:
        nonlocal attempt
        attempt += 1
        if attempt == 1:
            raise ValueError("сбой прохода")
        return [x.upper() for x in items]

    batcher = MicroBatcher(run, window_ms=20.0, max_items=64)
    try:
        first = await asyncio.gather(
            batcher.submit(None, ["a"]),
            batcher.submit(None, ["b"]),
            return_exceptions=True,
        )
        assert all(isinstance(r, ValueError) for r in first)

        second = await asyncio.gather(
            batcher.submit(None, ["c"]),
            batcher.submit(None, ["d"]),
        )
        assert list(second) == [["C"], ["D"]]
    finally:
        await batcher.aclose()


async def test_cancelled_request_before_execution_does_not_break_others() -> None:
    calls: list[list[str]] = []

    def run(_key: None, items: list[str]) -> list[str]:
        calls.append(list(items))
        return list(items)

    batcher = MicroBatcher(run, window_ms=40.0, max_items=64)
    try:
        t1 = asyncio.create_task(batcher.submit(None, ["keep1"]))
        t_cancel = asyncio.create_task(batcher.submit(None, ["drop"]))
        t2 = asyncio.create_task(batcher.submit(None, ["keep2"]))
        await asyncio.sleep(0)
        t_cancel.cancel()
        with pytest.raises(asyncio.CancelledError):
            await t_cancel
        assert await t1 == ["keep1"]
        assert await t2 == ["keep2"]
    finally:
        await batcher.aclose()

    assert calls == [["keep1", "keep2"]]


async def test_cancelled_request_during_execution_does_not_break_batch() -> None:
    started = threading.Event()
    release = threading.Event()

    def run(_key: None, items: list[str]) -> list[str]:
        started.set()
        release.wait(timeout=5.0)
        return [x.upper() for x in items]

    batcher = MicroBatcher(run, window_ms=20.0, max_items=64)
    try:
        t_cancel = asyncio.create_task(batcher.submit(None, ["drop"]))
        t_keep = asyncio.create_task(batcher.submit(None, ["keep"]))
        await asyncio.to_thread(started.wait, 5.0)
        t_cancel.cancel()
        with pytest.raises(asyncio.CancelledError):
            await t_cancel
        release.set()
        assert await t_keep == ["KEEP"]
    finally:
        release.set()
        await batcher.aclose()


async def test_aclose_drains_and_rejects_new_submissions() -> None:
    def echo(_key: None, items: list[str]) -> list[str]:
        return list(items)

    batcher = MicroBatcher(echo, window_ms=50.0, max_items=64)
    pending = asyncio.create_task(batcher.submit(None, ["x"]))
    await asyncio.sleep(0)
    await batcher.aclose()

    assert await pending == ["x"]
    assert batcher._worker is None

    with pytest.raises(BatcherClosedError):
        await batcher.submit(None, ["y"])
