import asyncio
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass


class BatcherClosedError(Exception):
    pass


@dataclass(slots=True)
class BatchStats:
    passes: int = 0
    requests: int = 0
    items: int = 0

    def snapshot(self) -> dict[str, int | float]:
        return {
            "passes": self.passes,
            "requests": self.requests,
            "items": self.items,
            "avg_batch_size": round(self.requests / self.passes, 2) if self.passes else 0.0,
            "avg_items": round(self.items / self.passes, 2) if self.passes else 0.0,
        }


@dataclass(slots=True)
class _Pending[KeyT, ItemT, ResultT]:
    key: KeyT
    items: list[ItemT]
    future: asyncio.Future[list[ResultT]]
    enqueued_at: float


class MicroBatcher[KeyT, ItemT, ResultT]:
    def __init__(
        self,
        run_batch: Callable[[KeyT, list[ItemT]], list[ResultT]],
        *,
        window_ms: float,
        max_items: int,
    ) -> None:
        self._run_batch = run_batch
        self._window_s = max(0.0, window_ms) / 1000.0
        self._max_items = max(1, max_items)
        self._queue: deque[_Pending[KeyT, ItemT, ResultT]] = deque()
        self._wakeup = asyncio.Event()
        self._direct_lock = asyncio.Lock()
        self._worker: asyncio.Task[None] | None = None
        self._closed = False
        self.stats = BatchStats()

    async def submit(self, key: KeyT, items: list[ItemT]) -> list[ResultT]:
        if self._closed:
            raise BatcherClosedError
        if self._window_s <= 0:
            async with self._direct_lock:
                if self._closed:
                    raise BatcherClosedError
                result = await asyncio.to_thread(self._run_batch, key, items)
                self.stats.passes += 1
                self.stats.requests += 1
                self.stats.items += len(items)
                return result

        loop = asyncio.get_running_loop()
        if self._worker is None or self._worker.done():
            self._worker = asyncio.create_task(self._loop())

        future: asyncio.Future[list[ResultT]] = loop.create_future()
        self._queue.append(_Pending(key=key, items=items, future=future, enqueued_at=loop.time()))
        self._wakeup.set()

        try:
            return await future
        except BaseException:
            if future.done() and not future.cancelled():
                future.exception()
            else:
                future.cancel()
            self._wakeup.set()
            raise

    async def aclose(self) -> None:
        self._closed = True
        self._wakeup.set()
        worker = self._worker
        self._worker = None
        if worker is not None and not worker.done():
            await worker

    def _prune_done(self) -> None:
        if not self._queue:
            return
        self._queue = deque(entry for entry in self._queue if not entry.future.done())

    def _is_batch_ready(self, key: KeyT) -> bool:
        total = 0
        for entry in self._queue:
            if entry.future.done() or entry.key != key:
                continue
            size = len(entry.items)
            if total == 0:
                total = size
                if total >= self._max_items:
                    return True
            elif total + size > self._max_items:
                return True
            else:
                total += size
                if total >= self._max_items:
                    return True
        return False

    def _pop_batch(self) -> tuple[KeyT, list[_Pending[KeyT, ItemT, ResultT]]] | None:
        self._prune_done()
        if not self._queue:
            return None

        key = self._queue[0].key
        batch: list[_Pending[KeyT, ItemT, ResultT]] = []
        remaining: deque[_Pending[KeyT, ItemT, ResultT]] = deque()
        total = 0
        full = False

        while self._queue:
            entry = self._queue.popleft()
            if entry.future.done():
                continue
            if not full and entry.key == key:
                size = len(entry.items)
                if not batch or total + size <= self._max_items:
                    batch.append(entry)
                    total += size
                    if total >= self._max_items:
                        full = True
                    continue
                full = True
            remaining.append(entry)

        self._queue = remaining
        if not batch:
            return None
        return key, batch

    async def _loop(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            self._prune_done()
            if not self._queue:
                if self._closed:
                    return
                self._wakeup.clear()
                await self._wakeup.wait()
                continue

            head = self._queue[0]
            deadline = head.enqueued_at + self._window_s
            while not self._closed and not self._is_batch_ready(head.key):
                remaining = deadline - loop.time()
                if remaining <= 0:
                    break
                self._wakeup.clear()
                try:
                    await asyncio.wait_for(self._wakeup.wait(), timeout=remaining)
                except TimeoutError:
                    break
                self._prune_done()
                if not self._queue:
                    break
                if self._queue[0] is not head:
                    head = self._queue[0]
                    deadline = head.enqueued_at + self._window_s

            popped = self._pop_batch()
            if popped is None:
                continue
            key, batch = popped
            await self._execute(key, batch)

    async def _execute(self, key: KeyT, batch: list[_Pending[KeyT, ItemT, ResultT]]) -> None:
        active = [entry for entry in batch if not entry.future.done()]
        if not active:
            return

        flat_items: list[ItemT] = []
        lengths: list[int] = []
        for entry in active:
            flat_items.extend(entry.items)
            lengths.append(len(entry.items))

        try:
            results = await asyncio.to_thread(self._run_batch, key, flat_items)
            if len(results) != len(flat_items):
                raise RuntimeError(
                    f"несовпадение размера батча: {len(results)} != {len(flat_items)}"
                )
        except Exception as exc:
            for entry in active:
                if not entry.future.done():
                    entry.future.set_exception(exc)
            return

        self.stats.passes += 1
        self.stats.requests += len(active)
        self.stats.items += len(flat_items)

        offset = 0
        for entry, length in zip(active, lengths, strict=True):
            chunk = results[offset : offset + length]
            offset += length
            if not entry.future.done():
                entry.future.set_result(chunk)
