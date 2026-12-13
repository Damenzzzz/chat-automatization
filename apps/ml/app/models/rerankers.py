from typing import Any

QWEN3_PREFIX = (
    "<|im_start|>system\nJudge whether the Document meets the requirements based on the Query "
    'and the Instruct provided. Note that the answer can only be "yes" or "no".<|im_end|>\n'
    "<|im_start|>user\n"
)
QWEN3_SUFFIX = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"


def _chunks[T](items: list[T], size: int) -> list[list[T]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


class Qwen3Reranker:
    def __init__(
        self,
        name: str,
        *,
        device: str,
        dtype: Any,
        instruction: str,
        max_tokens: int,
        batch_size: int,
    ) -> None:
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self.name = name
        self.device = device
        self.instruction = instruction
        self.max_tokens = max_tokens
        self.batch_size = batch_size
        self.tokenizer: Any = AutoTokenizer.from_pretrained(name, padding_side="left")
        loaded: Any = AutoModelForCausalLM.from_pretrained(name, dtype=dtype)
        self.model: Any = loaded.to(device).eval()
        self.true_id = self.tokenizer.convert_tokens_to_ids("yes")
        self.false_id = self.tokenizer.convert_tokens_to_ids("no")
        self.prefix = self.tokenizer.encode(QWEN3_PREFIX, add_special_tokens=False)
        self.suffix = self.tokenizer.encode(QWEN3_SUFFIX, add_special_tokens=False)

    def _format(self, query: str, doc: str) -> str:
        return f"<Instruct>: {self.instruction}\n<Query>: {query}\n<Document>: {doc}"

    def score_pairs(self, pairs: list[tuple[str, str]]) -> list[float]:
        import torch

        scores: list[float] = []
        budget = self.max_tokens - len(self.prefix) - len(self.suffix)
        for batch in _chunks(pairs, self.batch_size):
            inputs = self.tokenizer(
                [self._format(query, doc) for query, doc in batch],
                padding=False,
                truncation="longest_first",
                return_attention_mask=False,
                max_length=budget,
            )
            inputs["input_ids"] = [self.prefix + ids + self.suffix for ids in inputs["input_ids"]]
            padded = self.tokenizer.pad(
                inputs, padding=True, return_tensors="pt", max_length=self.max_tokens
            )
            padded = {k: v.to(self.device) for k, v in padded.items()}
            with torch.no_grad():
                logits = self.model(**padded, logits_to_keep=1).logits[:, -1, :]
            pair = torch.stack([logits[:, self.false_id], logits[:, self.true_id]], dim=1)
            scores.extend(torch.nn.functional.log_softmax(pair, dim=1)[:, 1].exp().tolist())
        return scores

    def score(self, query: str, documents: list[str]) -> list[float]:
        return self.score_pairs([(query, doc) for doc in documents])


class CrossEncoderReranker:
    def __init__(
        self, name: str, *, device: str, dtype: Any, max_tokens: int, batch_size: int
    ) -> None:
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        self.name = name
        self.device = device
        self.max_tokens = max_tokens
        self.batch_size = batch_size
        self.tokenizer: Any = AutoTokenizer.from_pretrained(name)
        loaded: Any = AutoModelForSequenceClassification.from_pretrained(name, dtype=dtype)
        self.model: Any = loaded.to(device).eval()

    def score_pairs(self, pairs: list[tuple[str, str]]) -> list[float]:
        import torch

        scores: list[float] = []
        for batch in _chunks(pairs, self.batch_size):
            inputs = self.tokenizer(
                [[query, doc] for query, doc in batch],
                padding=True,
                truncation=True,
                return_tensors="pt",
                max_length=self.max_tokens,
            ).to(self.device)
            with torch.no_grad():
                logits = self.model(**inputs, return_dict=True).logits.view(-1).float()
            scores.extend(torch.sigmoid(logits).tolist())
        return scores

    def score(self, query: str, documents: list[str]) -> list[float]:
        return self.score_pairs([(query, doc) for doc in documents])
