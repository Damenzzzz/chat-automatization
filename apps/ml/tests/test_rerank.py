import math
from types import SimpleNamespace
from typing import Any

import torch
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models.fake import FakeReranker
from app.models.rerankers import CrossEncoderReranker, Qwen3Reranker
from tests.conftest import wait_ready


def test_rerank_contract(client: TestClient) -> None:
    docs = ["Тормозные колодки", "Розовые пионы букет", "пионы"]
    response = client.post("/rerank", json={"query": "розовые пионы", "documents": docs})

    assert response.status_code == 200
    body = response.json()
    assert body["model"] == "fake-reranker"
    assert len(body["scores"]) == 3
    assert body["scores"][1] > body["scores"][2] > body["scores"][0]


def test_rerank_limits(client: TestClient) -> None:
    assert client.post("/rerank", json={"query": "", "documents": ["x"]}).status_code == 422
    assert client.post("/rerank", json={"query": "x", "documents": []}).status_code == 422
    too_many = {"query": "x", "documents": ["d"] * 101}
    assert client.post("/rerank", json=too_many).status_code == 413


def test_fake_reranker_score_pairs_matches_score() -> None:
    reranker = FakeReranker()
    pairs = [
        ("розовые пионы", "Розовые пионы букет"),
        ("розовые пионы", "Тормозные колодки"),
        ("красные розы", "Букет красные розы"),
    ]
    batch_scores = reranker.score_pairs(pairs)
    expected = [
        *reranker.score("розовые пионы", ["Розовые пионы букет", "Тормозные колодки"]),
        *reranker.score("красные розы", ["Букет красные розы"]),
    ]
    assert batch_scores == expected


def test_cross_encoder_score_pairs_matches_individual_scores() -> None:
    class StubBatch(dict[str, torch.Tensor]):
        def to(self, _device: str) -> "StubBatch":
            return self

    class StubTokenizer:
        def __call__(self, pairs: list[list[str]], **_kwargs: Any) -> StubBatch:
            values = [float(len(q) + len(d)) for q, d in pairs]
            return StubBatch({"lengths": torch.tensor(values, dtype=torch.float32)})

    class StubModel:
        def __call__(self, lengths: torch.Tensor, **_kwargs: Any) -> SimpleNamespace:
            return SimpleNamespace(logits=(lengths - 10.0).unsqueeze(-1))

    reranker = object.__new__(CrossEncoderReranker)
    reranker.name = "stub-cross"
    reranker.device = "cpu"
    reranker.max_tokens = 128
    reranker.batch_size = 2
    reranker.tokenizer = StubTokenizer()
    reranker.model = StubModel()

    pairs = [("q1", "doc one"), ("q2", "much longer document"), ("q3", "d")]
    scores = reranker.score_pairs(pairs)
    single = [reranker.score(q, [d])[0] for q, d in pairs]
    assert all(math.isclose(a, b, rel_tol=1e-6) for a, b in zip(scores, single, strict=True))


def test_qwen3_score_pairs_matches_individual_scores() -> None:
    class StubTokenizer:
        def __call__(self, texts: list[str], **_kwargs: Any) -> dict[str, list[list[int]]]:
            return {"input_ids": [[len(t)] for t in texts]}

        def pad(
            self, inputs: dict[str, list[list[int]]], **_kwargs: Any
        ) -> dict[str, torch.Tensor]:
            return {"input_ids": torch.tensor(inputs["input_ids"], dtype=torch.long)}

    class StubModel:
        def __call__(self, input_ids: torch.Tensor, **_kwargs: Any) -> SimpleNamespace:
            score_val = input_ids[:, 1].float() / 20.0
            logits = torch.stack([-score_val, score_val], dim=1).unsqueeze(1)
            return SimpleNamespace(logits=logits)

    reranker = object.__new__(Qwen3Reranker)
    reranker.name = "stub-qwen3"
    reranker.device = "cpu"
    reranker.instruction = "find"
    reranker.max_tokens = 128
    reranker.batch_size = 2
    reranker.true_id = 1
    reranker.false_id = 0
    reranker.prefix = [1]
    reranker.suffix = [2]
    reranker.tokenizer = StubTokenizer()
    reranker.model = StubModel()

    pairs = [("q1", "short"), ("q2", "much longer doc"), ("q3", "mid")]
    scores = reranker.score_pairs(pairs)
    single = [reranker.score(q, [d])[0] for q, d in pairs]
    assert all(math.isclose(a, b, rel_tol=1e-6) for a, b in zip(scores, single, strict=True))


def test_reranker_off_returns_503_and_keeps_embeddings() -> None:
    settings = Settings(ml_embedder="fake", ml_reranker="off", ml_asr="off")
    with TestClient(create_app(settings)) as client:
        health = wait_ready(client)
        assert health["status"] == "ok"
        assert health["reranker"]["backend"] == "off"
        assert health["reranker"]["loaded"] is False
        response = client.post("/rerank", json={"query": "пион", "documents": ["пион"]})
        assert response.status_code == 503
        assert response.json()["detail"] == "reranker_disabled"
        assert client.post("/embed", json={"texts": ["пион"]}).status_code == 200
