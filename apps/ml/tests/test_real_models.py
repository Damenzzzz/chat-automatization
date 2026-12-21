import os
from pathlib import Path

import pytest

from app.config import Backend, Settings
from app.hub import build_embedder, build_reranker, build_transcriber
from app.models.asr import Transcriber

pytestmark = pytest.mark.skipif(
    os.environ.get("ML_REAL_MODELS") != "1", reason="настоящие модели: ML_REAL_MODELS=1"
)

DOCS = [
    "Букет из 15 розовых пионов в крафтовой упаковке",
    "Букет из 25 красных роз Freedom 60 см",
    "Тормозные колодки передние Toyota Camry 70",
]


def _dot(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


@pytest.mark.parametrize("backend", ["qwen3", "bge-m3", "bge-m3-onnx"])
def test_real_embedder_ranks_relevant_docs(backend: Backend) -> None:
    embedder = build_embedder(Settings(ml_embedder=backend), "cpu")
    docs = embedder.encode(DOCS, "document")
    ru, kk = embedder.encode(["есть розовые пионы?", "қызыл раушан гүлдері бар ма?"], "query")

    assert embedder.dim == 1024 and len(docs[0]) == 1024
    assert max(range(3), key=lambda i: _dot(ru, docs[i])) == 0
    assert min(range(3), key=lambda i: _dot(kk, docs[i])) == 2
    if backend == "qwen3":
        assert max(range(3), key=lambda i: _dot(kk, docs[i])) == 1


@pytest.mark.parametrize("backend", ["qwen3", "bge-m3", "bge-m3-onnx"])
def test_real_reranker_prefers_relevant_doc(backend: Backend) -> None:
    reranker = build_reranker(Settings(ml_reranker=backend), "cpu")
    assert reranker is not None
    scores = reranker.score("розовые пионы на день рождения", DOCS)

    assert all(0.0 <= s <= 1.0 for s in scores)
    assert scores[0] > scores[1] >= scores[2]


AUDIO_DIR = os.environ.get("ML_TEST_AUDIO_DIR")


def _audio(name: str) -> bytes:
    if not AUDIO_DIR or not (Path(AUDIO_DIR) / name).exists():
        pytest.skip(f"нет файла {name} в ML_TEST_AUDIO_DIR")
    return (Path(AUDIO_DIR) / name).read_bytes()


@pytest.fixture(scope="module")
def transcriber() -> Transcriber:
    return build_transcriber(Settings(ml_asr="faster-whisper"), "cpu")


def test_real_asr_russian_uses_base_model(transcriber: Transcriber) -> None:
    result = transcriber.transcribe(_audio("ru.aiff"))
    assert result.language == "ru"
    assert result.model == Settings().asr_model
    assert "букет" in result.text.lower()


def test_real_asr_kazakh_uses_tuned_model(transcriber: Transcriber) -> None:
    result = transcriber.transcribe(_audio("kk.aiff"))
    assert result.language == "kk"
    assert result.model == Settings().kk_asr_model
    assert "гүл шоғы" in result.text.lower()
