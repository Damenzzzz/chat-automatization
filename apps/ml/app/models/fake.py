import hashlib
import math
import random

from app.models.asr import AudioError, Transcript
from app.models.base import EMBEDDING_DIM, Kind


class FakeEmbedder:
    name = "fake-embedder"
    dim = EMBEDDING_DIM

    def encode(self, texts: list[str], kind: Kind) -> list[list[float]]:
        vectors = []
        for text in texts:
            seed = int.from_bytes(hashlib.sha256(f"{kind}:{text}".encode()).digest()[:8], "big")
            rng = random.Random(seed)  # noqa: S311
            vec = [rng.gauss(0, 1) for _ in range(self.dim)]
            norm = math.sqrt(sum(v * v for v in vec))
            vectors.append([v / norm for v in vec])
        return vectors


class FakeReranker:
    name = "fake-reranker"

    def score_pairs(self, pairs: list[tuple[str, str]]) -> list[float]:
        scores: list[float] = []
        for query, doc in pairs:
            words = set(query.lower().split())
            scores.append(len(words & set(doc.lower().split())) / (len(words) or 1))
        return scores

    def score(self, query: str, documents: list[str]) -> list[float]:
        return self.score_pairs([(query, doc) for doc in documents])


class FakeTranscriber:
    name = "fake-asr"

    def transcribe(self, audio: bytes, hotwords: str | None = None) -> Transcript:
        if audio.startswith(b"bad"):
            raise AudioError("не удалось прочитать аудио")
        language = "kk" if audio.startswith(b"kk") else "ru"
        return Transcript(
            text=f"расшифровка {len(audio)} байт",
            language=language,
            language_probability=1.0,
            duration=1.0,
            model=self.name,
        )
