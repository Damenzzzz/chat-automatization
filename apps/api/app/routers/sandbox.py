import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from pydantic import BaseModel, Field
from redis.asyncio import Redis
from sqlalchemy import select

from app.agent.checks import last_check, public_usage, run_check
from app.agent.runtime import Agent, get_agent
from app.agent.sandbox import sandbox_conversation
from app.auth.deps import Principal, audit_impersonation, require_role
from app.core.config import get_settings
from app.core.images import PHOTO_MAX_BYTES, ImageRejectedError
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.core.storage import Storage, get_storage
from app.db.session import tenant_session
from app.llm import LLM, LLMError, get_llm
from app.models import Product
from app.photos import PhotoError, save_photo
from app.routers.conversations import CardOut

router = APIRouter(prefix="/sandbox", tags=["sandbox"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
AgentDep = Annotated[Agent, Depends(get_agent)]
RedisDep = Annotated[Redis, Depends(get_redis)]
AUDIT = Depends(audit_impersonation)
SESSION_ID = r"^[A-Za-z0-9_-]+$"


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    session_id: str = Field(min_length=1, max_length=64, pattern=SESSION_ID)


class ChatOut(BaseModel):
    conversation_id: uuid.UUID
    reply: str | None
    human_mode: bool
    intent: str | None
    lang: str | None
    trace: list[dict[str, Any]]
    usage: list[dict[str, Any]]
    cards: list[CardOut] = Field(default_factory=list)


class AutotestIn(BaseModel):
    count: int = Field(20, ge=1, le=30)


@router.post("/chat", dependencies=[AUDIT])
async def chat(body: ChatIn, principal: Member, agent: AgentDep, redis: RedisDep) -> ChatOut:
    per_hour = get_settings().sandbox_messages_per_hour
    await limit(redis, f"sandbox:chat:{principal.tenant_id}", per_hour, 3600)
    conversation_id = await sandbox_conversation(principal.tenant_id, body.session_id)
    return await answer(agent, principal.tenant_id, conversation_id, body.message)


@router.post("/photo", dependencies=[AUDIT])
async def chat_photo(
    principal: Member,
    agent: AgentDep,
    redis: RedisDep,
    storage: Annotated[Storage, Depends(get_storage)],
    file: Annotated[UploadFile, File()],
    session_id: Annotated[str, Form(min_length=1, max_length=64, pattern=SESSION_ID)],
    message: Annotated[str, Form(max_length=2000)] = "",
) -> ChatOut:
    per_hour = get_settings().sandbox_messages_per_hour
    await limit(redis, f"sandbox:chat:{principal.tenant_id}", per_hour, 3600)
    data = await file.read(PHOTO_MAX_BYTES + 1)
    conversation_id = await sandbox_conversation(principal.tenant_id, session_id)
    try:
        photo = await save_photo(storage, principal.tenant_id, uuid.uuid4(), data, conversation_id)
    except ImageRejectedError as exc:
        code = (
            status.HTTP_413_CONTENT_TOO_LARGE
            if str(exc) == "image_too_large"
            else status.HTTP_415_UNSUPPORTED_MEDIA_TYPE
        )
        raise HTTPException(code, str(exc)) from None
    except PhotoError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from None
    return await answer(agent, principal.tenant_id, conversation_id, message, [photo])


async def answer(
    agent: Agent,
    tenant_id: uuid.UUID,
    conversation_id: uuid.UUID,
    text: str,
    media: list[dict[str, Any]] | None = None,
) -> ChatOut:
    turn = await agent.run(
        tenant_id=tenant_id,
        conversation_id=conversation_id,
        text=text,
        sandbox=True,
        media=media,
    )
    named = next((s.get("products") for s in turn.trace if s.get("node") == "send"), None) or []
    async with tenant_session(tenant_id) as session:
        rows = await session.scalars(
            select(Product).where(Product.id.in_([uuid.UUID(i) for i in named]))
        )
        products = {str(p.id): p for p in rows}
    return ChatOut(
        cards=[CardOut.of(products[i]) for i in named if i in products],
        conversation_id=conversation_id,
        reply=turn.reply,
        human_mode=turn.human_mode,
        intent=turn.intent,
        lang=turn.lang,
        trace=turn.trace,
        usage=[public_usage(entry) for entry in turn.usage],
    )


@router.post("/autotest", dependencies=[AUDIT])
async def run_autotest(
    principal: Member,
    agent: AgentDep,
    redis: RedisDep,
    llm: Annotated[LLM | None, Depends(get_llm)],
    body: AutotestIn | None = None,
) -> dict[str, Any]:
    if llm is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "llm_unavailable")
    per_hour = get_settings().sandbox_autotests_per_hour
    await limit(redis, f"sandbox:autotest:{principal.tenant_id}", per_hour, 3600)
    try:
        return await run_check(agent, llm, redis, principal.tenant_id, (body or AutotestIn()).count)
    except LLMError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "llm_failed") from exc


@router.get("/autotest")
async def last_autotest(principal: Member, redis: RedisDep) -> dict[str, Any] | None:
    saved = await last_check(redis, principal.tenant_id)
    if saved is None:
        return None
    return {**saved.report, "checked_at": saved.checked_at.isoformat()}
