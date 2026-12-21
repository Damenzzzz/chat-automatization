from functools import lru_cache
from typing import Annotated, Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

Backend = Literal["qwen3", "bge-m3", "bge-m3-onnx", "fake"]
RerankerBackend = Backend | Literal["off"]

QUERY_TASK = (
    "Given a shopper's question in Russian or Kazakh, "
    "retrieve matching products from a shop catalog"
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    env: Literal["dev", "test", "prod"] = "dev"
    log_level: str = "INFO"

    ml_embedder: Backend = "bge-m3"
    ml_reranker: RerankerBackend = "bge-m3"
    ml_device: str = "auto"
    ml_dtype: str = "auto"
    ml_threads: Annotated[int, Field(ge=0)] = 0
    ml_onnx_cpu_mem_arena: bool = False
    ml_preload: bool = True
    ml_query_task: str = QUERY_TASK

    ml_max_texts: int = 256
    ml_max_text_chars: int = 8000
    ml_embed_batch_size: int = 32
    ml_embed_max_tokens: int = 512
    ml_rerank_max_docs: int = 100
    ml_rerank_batch_size: int = 8
    ml_rerank_max_tokens: int = 1024
    ml_batch_window_ms: float = 5.0
    ml_batch_max_texts: int = 32
    ml_batch_max_pairs: int = 8

    ml_asr: Literal["faster-whisper", "fake", "off"] = "faster-whisper"
    asr_model: str = "large-v3-turbo"
    kk_asr_model: str = "shyngys879/kazakh-whisper-large-v3-turbo"
    ml_asr_idle_seconds: Annotated[float, Field(ge=0)] = 300
    ml_asr_compute_type: str = "auto"
    ml_asr_dir: str = "/models/ct2"
    ml_max_audio_bytes: int = 25 * 1024 * 1024
    ml_max_audio_seconds: float = 600.0
    ml_max_hotwords_chars: int = 500


@lru_cache
def get_settings() -> Settings:
    return Settings()
