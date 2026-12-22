import structlog

from app.mlclient import MLError, RerankerDisabledError
from app.search.types import SearchML

log = structlog.get_logger()


async def embed_query(ml: SearchML, query: str) -> list[float] | None:
    try:
        [vector] = await ml.embed([query], "query")
    except MLError as exc:
        log.warning("search.embed_failed", error=str(exc))
        return None
    return vector


async def rerank(ml: SearchML, query: str, documents: list[str]) -> list[float] | None:
    if not documents:
        return []
    try:
        return await ml.rerank(query, documents)
    except RerankerDisabledError:
        return None
    except MLError as exc:
        log.warning("search.rerank_failed", error=str(exc))
        return None
