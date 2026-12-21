import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from typing import Annotated, Any

import structlog
from fastapi import FastAPI, Form, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field

from app.config import Settings, get_settings
from app.hub import ModelHub, NotReadyError
from app.models.asr import AudioError, AudioTooLongError
from app.models.base import Kind


class EmbedIn(BaseModel):
    texts: list[str] = Field(min_length=1)
    kind: Kind = "document"


class EmbedOut(BaseModel):
    model: str
    dim: int
    embeddings: list[list[float]]


class RerankIn(BaseModel):
    query: str = Field(min_length=1)
    documents: list[str] = Field(min_length=1)


class RerankOut(BaseModel):
    model: str
    scores: list[float]


class TranscribeOut(BaseModel):
    text: str
    language: str
    language_probability: float
    duration: float
    model: str


def _configure_logging(settings: Settings) -> None:
    logging.basicConfig(format="%(message)s", level=settings.log_level)
    structlog.configure(
        processors=[
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso"),
            structlog.processors.JSONRenderer()
            if settings.env == "prod"
            else structlog.dev.ConsoleRenderer(),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(
            logging.getLevelName(settings.log_level)
        ),
    )


def _hub(request: Request) -> ModelHub:
    hub: ModelHub = request.app.state.hub
    return hub


def _not_ready(hub: ModelHub) -> HTTPException:
    detail = "models_failed" if hub.status == "error" else "models_loading"
    return HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    _configure_logging(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        hub = ModelHub(settings)
        app.state.hub = hub
        loader = asyncio.create_task(hub.load())
        app.state.loader = loader
        try:
            yield
        finally:
            if not loader.done():
                loader.cancel()
                with suppress(asyncio.CancelledError):
                    await loader
            await hub.aclose()

    app = FastAPI(title="Satushy ML", version="0.1.0", lifespan=lifespan)

    @app.get("/health", tags=["system"])
    async def health(request: Request) -> dict[str, Any]:
        return _hub(request).health()

    @app.post("/embed")
    async def embed(body: EmbedIn, request: Request) -> EmbedOut:
        if len(body.texts) > settings.ml_max_texts:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "too_many_texts")
        if any(len(t) > settings.ml_max_text_chars for t in body.texts):
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "text_too_long")
        hub = _hub(request)
        try:
            vectors = await hub.embed(body.texts, body.kind)
        except NotReadyError as exc:
            raise _not_ready(hub) from exc
        assert hub.embedder is not None  # noqa: S101
        return EmbedOut(model=hub.embedder.name, dim=hub.embedder.dim, embeddings=vectors)

    @app.post("/rerank")
    async def rerank(body: RerankIn, request: Request) -> RerankOut:
        if settings.ml_reranker == "off":
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "reranker_disabled")
        if len(body.documents) > settings.ml_rerank_max_docs:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "too_many_documents")
        texts = [body.query, *body.documents]
        if any(len(t) > settings.ml_max_text_chars for t in texts):
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "text_too_long")
        hub = _hub(request)
        try:
            scores = await hub.rerank(body.query, body.documents)
        except NotReadyError as exc:
            raise _not_ready(hub) from exc
        assert hub.reranker is not None  # noqa: S101
        return RerankOut(model=hub.reranker.name, scores=scores)

    @app.post("/transcribe")
    async def transcribe(
        file: UploadFile, request: Request, hotwords: Annotated[str, Form()] = ""
    ) -> TranscribeOut:
        if settings.ml_asr == "off":
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "asr_disabled")
        hotwords = hotwords.strip()
        if len(hotwords) > settings.ml_max_hotwords_chars:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "hotwords_too_long")
        audio = await file.read(settings.ml_max_audio_bytes + 1)
        if len(audio) > settings.ml_max_audio_bytes:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "audio_too_large")
        if not audio:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "audio_empty")
        hub = _hub(request)
        try:
            result = await hub.transcribe(audio, hotwords or None)
        except NotReadyError as exc:
            detail = "asr_failed" if hub.asr_error else "asr_loading"
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail) from exc
        except AudioTooLongError as exc:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "audio_too_long") from exc
        except AudioError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "audio_invalid") from exc
        return TranscribeOut(
            text=result.text,
            language=result.language,
            language_probability=result.language_probability,
            duration=result.duration,
            model=result.model,
        )

    return app


app = create_app()
