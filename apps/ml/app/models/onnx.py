from typing import cast

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download
from numpy.typing import NDArray
from tokenizers import Tokenizer

from app.models.base import EMBEDDING_DIM, Kind

EMBEDDER_REPO = "Xenova/bge-m3"
EMBEDDER_REVISION = "4de13258303883538bd53b696b452bf8099f0858"
RERANKER_REPO = "onnx-community/bge-reranker-v2-m3-ONNX"
RERANKER_REVISION = "6f5ff65298512715a1e669753bc754d2bc8f367b"


class OnnxModel:
    def __init__(
        self,
        repo: str,
        revision: str,
        *,
        max_tokens: int,
        batch_size: int,
        threads: int,
        cpu_mem_arena: bool,
    ) -> None:
        self.name = f"{repo}/int8"
        self.batch_size = batch_size
        self.tokenizer = Tokenizer.from_file(
            hf_hub_download(repo, "tokenizer.json", revision=revision)
        )
        padding = "<pad>"
        self.tokenizer.enable_padding(pad_id=1, pad_token=padding)
        self.tokenizer.enable_truncation(max_length=max_tokens, strategy="longest_first")

        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.enable_cpu_mem_arena = cpu_mem_arena
        options.enable_mem_pattern = cpu_mem_arena
        self.session = ort.InferenceSession(
            hf_hub_download(repo, "onnx/model_int8.onnx", revision=revision),
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )
        self.input_names = [arg.name for arg in self.session.get_inputs()]

    def run(self, texts: list[str] | list[tuple[str, str]], output: str) -> NDArray[np.float32]:
        encoded = self.tokenizer.encode_batch(texts)
        values = {
            "input_ids": [item.ids for item in encoded],
            "attention_mask": [item.attention_mask for item in encoded],
            "token_type_ids": [item.type_ids for item in encoded],
        }
        inputs = {name: np.asarray(values[name], dtype=np.int64) for name in self.input_names}
        [result] = self.session.run([output], inputs)
        return cast(NDArray[np.float32], result)


class OnnxEmbedder(OnnxModel):
    dim: int = EMBEDDING_DIM

    def encode(self, texts: list[str], kind: Kind) -> list[list[float]]:
        vectors: list[list[float]] = []
        for start in range(0, len(texts), self.batch_size):
            batch = [text.strip() for text in texts[start : start + self.batch_size]]
            cls = self.run(batch, "last_hidden_state")[:, 0, :]
            norm = np.linalg.norm(cls, axis=1, keepdims=True)
            vectors.extend((cls / np.maximum(norm, 1e-12)).tolist())
        return vectors


class OnnxReranker(OnnxModel):
    def score_pairs(self, pairs: list[tuple[str, str]]) -> list[float]:
        scores: list[float] = []
        for start in range(0, len(pairs), self.batch_size):
            batch = pairs[start : start + self.batch_size]
            logits = self.run(batch, "logits").reshape(-1)
            scores.extend(np.exp(-np.logaddexp(0, -logits)).tolist())
        return scores

    def score(self, query: str, documents: list[str]) -> list[float]:
        return self.score_pairs([(query, doc) for doc in documents])
