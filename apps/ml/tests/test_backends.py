from typing import Any

import pytest

from app import hub
from app.config import QUERY_TASK, Settings


class Capture:
    def __init__(self, name: str, **kwargs: Any) -> None:
        self.name, self.kwargs, self.dim = name, kwargs, 1024


@pytest.fixture(autouse=True)
def capture(monkeypatch: pytest.MonkeyPatch) -> None:
    for attr in ("SentenceTransformerEmbedder", "Qwen3Reranker", "CrossEncoderReranker"):
        monkeypatch.setattr(hub, attr, Capture)


def test_qwen3_backends() -> None:
    settings = Settings(ml_embedder="qwen3", ml_reranker="qwen3")
    embedder: Any = hub.build_embedder(settings, "cpu")
    reranker: Any = hub.build_reranker(settings, "cpu")

    assert embedder.name == "Qwen/Qwen3-Embedding-0.6B"
    assert embedder.kwargs["query_prompt"] == f"Instruct: {QUERY_TASK}\nQuery:"
    assert embedder.kwargs["padding_side"] == "left"
    assert str(embedder.kwargs["dtype"]) == "torch.float32"
    assert reranker.name == "Qwen/Qwen3-Reranker-0.6B"
    assert reranker.kwargs["instruction"] == QUERY_TASK


def test_bge_m3_backends_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ML_EMBEDDER", "bge-m3")
    monkeypatch.setenv("ML_RERANKER", "bge-m3")
    settings = Settings()
    embedder: Any = hub.build_embedder(settings, "cpu")
    reranker: Any = hub.build_reranker(settings, "cpu")

    assert embedder.name == "BAAI/bge-m3"
    assert embedder.kwargs["query_prompt"] is None
    assert reranker.name == "BAAI/bge-reranker-v2-m3"
    assert reranker.kwargs["max_tokens"] == 512


def test_onnx_backends_preserve_limits_and_use_cpu_options(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.models import onnx

    def capture_onnx(name: str, revision: str, **options: Any) -> Capture:
        return Capture(name, revision=revision, **options)

    monkeypatch.setattr(onnx, "OnnxEmbedder", capture_onnx)
    monkeypatch.setattr(onnx, "OnnxReranker", capture_onnx)
    monkeypatch.delenv("ML_ONNX_CPU_MEM_ARENA", raising=False)
    settings = Settings(
        ml_embedder="bge-m3-onnx",
        ml_reranker="bge-m3-onnx",
        ml_threads=4,
        ml_embed_max_tokens=400,
        ml_embed_batch_size=16,
        ml_rerank_max_tokens=1024,
        ml_rerank_batch_size=8,
    )
    embedder: Any = hub.build_embedder(settings, "cpu")
    reranker: Any = hub.build_reranker(settings, "cpu")

    assert embedder.name == onnx.EMBEDDER_REPO
    assert embedder.kwargs == {
        "revision": onnx.EMBEDDER_REVISION,
        "max_tokens": 400,
        "batch_size": 16,
        "threads": 4,
        "cpu_mem_arena": True,
    }
    assert reranker.name == onnx.RERANKER_REPO
    assert reranker.kwargs == {
        "revision": onnx.RERANKER_REVISION,
        "max_tokens": 512,
        "batch_size": 8,
        "threads": 4,
        "cpu_mem_arena": True,
    }
