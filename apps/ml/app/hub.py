import asyncio
import time
from functools import partial
from pathlib import Path
from typing import Any, Literal

import structlog

from app.batching import BatcherClosedError, MicroBatcher
from app.config import Settings
from app.models.asr import Transcriber, Transcript, WhisperTranscriber, ensure_ct2
from app.models.base import Embedder, Kind, Reranker, resolve_device, resolve_dtype
from app.models.embedders import SentenceTransformerEmbedder, qwen3_query_prompt
from app.models.fake import FakeEmbedder, FakeReranker, FakeTranscriber
from app.models.rerankers import CrossEncoderReranker, Qwen3Reranker

log = structlog.get_logger()

EMBEDDER_MODELS = {"qwen3": "Qwen/Qwen3-Embedding-0.6B", "bge-m3": "BAAI/bge-m3"}
RERANKER_MODELS = {"qwen3": "Qwen/Qwen3-Reranker-0.6B", "bge-m3": "BAAI/bge-reranker-v2-m3"}


class NotReadyError(Exception):
    pass


def build_embedder(settings: Settings, device: str) -> Embedder:
    if settings.ml_embedder == "fake":
        return FakeEmbedder()
    if settings.ml_embedder == "bge-m3-onnx":
        from app.models.onnx import EMBEDDER_REPO, EMBEDDER_REVISION, OnnxEmbedder

        return OnnxEmbedder(
            EMBEDDER_REPO,
            EMBEDDER_REVISION,
            max_tokens=settings.ml_embed_max_tokens,
            batch_size=settings.ml_embed_batch_size,
            threads=settings.ml_threads,
            cpu_mem_arena=settings.ml_onnx_cpu_mem_arena,
        )
    if settings.ml_embedder == "qwen3":
        return SentenceTransformerEmbedder(
            EMBEDDER_MODELS["qwen3"],
            device=device,
            dtype=resolve_dtype(settings.ml_dtype, device),
            query_prompt=qwen3_query_prompt(settings.ml_query_task),
            max_tokens=settings.ml_embed_max_tokens,
            batch_size=settings.ml_embed_batch_size,
            padding_side="left",
        )
    if settings.ml_embedder == "bge-m3":
        return SentenceTransformerEmbedder(
            EMBEDDER_MODELS["bge-m3"],
            device=device,
            dtype=resolve_dtype(settings.ml_dtype, device),
            query_prompt=None,
            max_tokens=settings.ml_embed_max_tokens,
            batch_size=settings.ml_embed_batch_size,
        )
    raise ValueError(f"неизвестный эмбеддер: {settings.ml_embedder}")


def build_reranker(settings: Settings, device: str) -> Reranker | None:
    if settings.ml_reranker == "off":
        return None
    if settings.ml_reranker == "bge-m3-onnx":
        from app.models.onnx import RERANKER_REPO, RERANKER_REVISION, OnnxReranker

        return OnnxReranker(
            RERANKER_REPO,
            RERANKER_REVISION,
            max_tokens=min(settings.ml_rerank_max_tokens, 512),
            batch_size=settings.ml_rerank_batch_size,
            threads=settings.ml_threads,
            cpu_mem_arena=settings.ml_onnx_cpu_mem_arena,
        )
    if settings.ml_reranker == "fake":
        return FakeReranker()
    if settings.ml_reranker == "qwen3":
        return Qwen3Reranker(
            RERANKER_MODELS["qwen3"],
            device=device,
            dtype=resolve_dtype(settings.ml_dtype, device),
            instruction=settings.ml_query_task,
            max_tokens=settings.ml_rerank_max_tokens,
            batch_size=settings.ml_rerank_batch_size,
        )
    if settings.ml_reranker == "bge-m3":
        return CrossEncoderReranker(
            RERANKER_MODELS["bge-m3"],
            device=device,
            dtype=resolve_dtype(settings.ml_dtype, device),
            max_tokens=min(settings.ml_rerank_max_tokens, 512),
            batch_size=settings.ml_rerank_batch_size,
        )
    raise ValueError(f"неизвестный реранкер: {settings.ml_reranker}")


def build_transcriber(settings: Settings, device: str) -> Transcriber:
    if settings.ml_asr == "fake":
        return FakeTranscriber()
    compute_type = settings.ml_asr_compute_type
    if compute_type == "auto":
        compute_type = "int8" if device == "cpu" else "float16"
    return WhisperTranscriber(
        settings.asr_model,
        settings.kk_asr_model,
        device=device,
        compute_type=compute_type,
        ct2_dir=Path(settings.ml_asr_dir),
        max_seconds=settings.ml_max_audio_seconds,
        prepare=partial(ensure_ct2, allow_conversion=settings.env != "prod"),
    )


class ModelHub:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.status: Literal["loading", "ok", "error"] = "loading"
        self.error: str | None = None
        legacy = {"bge-m3", "qwen3"}
        use_torch = settings.ml_embedder in legacy or settings.ml_reranker in legacy
        self.device = resolve_device(settings.ml_device) if use_torch else "cpu"
        self.asr_device = self.device if settings.ml_device == "auto" else settings.ml_device
        self.embedder: Embedder | None = None
        self.reranker: Reranker | None = None
        self._embed_batcher: MicroBatcher[Kind, str, list[float]] = MicroBatcher(
            self._encode_batch,
            window_ms=settings.ml_batch_window_ms,
            max_items=settings.ml_batch_max_texts,
        )
        self._rerank_batcher: MicroBatcher[None, tuple[str, str], float] = MicroBatcher(
            self._score_pairs_batch,
            window_ms=settings.ml_batch_window_ms,
            max_items=settings.ml_batch_max_pairs,
        )
        self.asr: Transcriber | None = None
        self.asr_error: str | None = None
        self._asr_lock = asyncio.Lock()
        self._asr_idle: asyncio.TimerHandle | None = None

    def _load_sync(self) -> None:
        started = time.perf_counter()
        embedder = build_embedder(self.settings, self.device)
        embedder.encode(["прогрев"], "query")
        reranker = build_reranker(self.settings, self.device)
        if reranker is not None:
            reranker.score("прогрев", ["прогрев"])
        self.embedder, self.reranker = embedder, reranker
        log.info(
            "ml.loaded",
            embedder=embedder.name,
            reranker=reranker.name if reranker else None,
            device=self.device,
            seconds=round(time.perf_counter() - started, 1),
        )

    async def load(self) -> None:
        try:
            await asyncio.to_thread(self._load_sync)
            self.status = "ok"
        except Exception as exc:
            log.exception("ml.load_failed")
            self.status, self.error = "error", repr(exc)

    def _unload_asr(self) -> None:
        self._asr_idle = None
        self.asr = None

    def _transcribe_sync(self, audio: bytes, hotwords: str | None) -> Transcript:
        if self.asr is None:
            try:
                self.asr = build_transcriber(self.settings, self.asr_device)
            except Exception as exc:
                log.exception("ml.asr_load_failed")
                self.asr_error = repr(exc)
                raise NotReadyError from exc
            self.asr_error = None
            log.info("ml.asr_loaded", model=self.asr.name)
        return self.asr.transcribe(audio, hotwords)

    def _encode_batch(self, kind: Kind, texts: list[str]) -> list[list[float]]:
        if self.embedder is None:
            raise NotReadyError
        return self.embedder.encode(texts, kind)

    def _score_pairs_batch(self, _key: None, pairs: list[tuple[str, str]]) -> list[float]:
        if self.reranker is None:
            raise NotReadyError
        return self.reranker.score_pairs(pairs)

    async def embed(self, texts: list[str], kind: Kind) -> list[list[float]]:
        if self.embedder is None:
            raise NotReadyError
        try:
            return await self._embed_batcher.submit(kind, texts)
        except BatcherClosedError as exc:
            raise NotReadyError from exc

    async def rerank(self, query: str, documents: list[str]) -> list[float]:
        if self.reranker is None:
            raise NotReadyError
        pairs = [(query, doc) for doc in documents]
        try:
            return await self._rerank_batcher.submit(None, pairs)
        except BatcherClosedError as exc:
            raise NotReadyError from exc

    async def aclose(self) -> None:
        await self._embed_batcher.aclose()
        await self._rerank_batcher.aclose()
        async with self._asr_lock:
            if self._asr_idle is not None:
                self._asr_idle.cancel()
            self._unload_asr()

    async def transcribe(self, audio: bytes, hotwords: str | None = None) -> Transcript:
        async with self._asr_lock:
            if self._asr_idle is not None:
                self._asr_idle.cancel()
                self._asr_idle = None
            work = asyncio.create_task(asyncio.to_thread(self._transcribe_sync, audio, hotwords))
            try:
                return await asyncio.shield(work)
            except asyncio.CancelledError:
                await asyncio.gather(work, return_exceptions=True)
                raise
            finally:
                delay = self.settings.ml_asr_idle_seconds
                if self.asr is not None and delay > 0:
                    self._asr_idle = asyncio.get_running_loop().call_later(delay, self._unload_asr)

    def health(self) -> dict[str, Any]:
        def info(model: Embedder | Reranker | None, backend: str) -> dict[str, Any]:
            return {
                "backend": backend,
                "model": model.name if model else None,
                "loaded": model is not None,
                **({"dim": model.dim} if model is not None and hasattr(model, "dim") else {}),
            }

        return {
            "status": self.status,
            "device": self.device,
            "error": self.error,
            "embedder": info(self.embedder, self.settings.ml_embedder),
            "reranker": info(self.reranker, self.settings.ml_reranker),
            "asr": {
                "backend": self.settings.ml_asr,
                "model": self.asr.name if self.asr else None,
                "loaded": self.asr is not None,
                "error": self.asr_error,
            },
            "batching": {
                "window_ms": self.settings.ml_batch_window_ms,
                "embed": self._embed_batcher.stats.snapshot(),
                "rerank": self._rerank_batcher.stats.snapshot(),
            },
        }
