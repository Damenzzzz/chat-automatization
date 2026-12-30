import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Any, cast

from fastapi import Depends
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import BaseCheckpointSaver
from sqlalchemy import select

from app.agent.checkpoint import get_checkpointer
from app.agent.graph import build_graph
from app.agent.nodes import AgentDeps, AgentNodes, confirmed_delivery
from app.agent.state import ChatState
from app.core.config import get_settings
from app.core.queue import Queue, get_queue
from app.core.storage import Storage, get_storage
from app.db.session import tenant_session
from app.llm import LLM, get_llm
from app.llm.deadline import llm_deadline
from app.mlclient import MLClient, get_ml_client
from app.models import Channel, Message, Tenant


@dataclass
class TurnResult:
    reply: str | None
    human_mode: bool
    intent: str | None
    lang: str | None
    trace: list[dict[str, Any]] = field(default_factory=list)
    usage: list[dict[str, Any]] = field(default_factory=list)


class Agent:
    def __init__(self, deps: AgentDeps, checkpointer: BaseCheckpointSaver[Any] | None) -> None:
        self.deps = deps
        self.nodes = AgentNodes(deps)
        self.graph = build_graph(self.nodes, checkpointer)

    async def resume_handoff(self, incoming: ChatState, config: RunnableConfig) -> bool:
        if not self.graph.checkpointer or not incoming.get("external_id"):
            return False
        checkpoint = await self.graph.aget_state(config)
        message_id = checkpoint.values.get("customer_message_id")
        if (
            not checkpoint.next
            or checkpoint.values.get("external_id") != incoming["external_id"]
            or not message_id
        ):
            return False
        async with tenant_session(uuid.UUID(incoming["tenant_id"])) as session:
            row = (
                await session.execute(
                    select(Message.trace, Tenant.bot_paused)
                    .join(Tenant, Tenant.id == Message.tenant_id)
                    .where(Message.id == uuid.UUID(message_id))
                )
            ).one_or_none()
            channel_paused = bool(
                incoming.get("channel_id")
                and await session.scalar(
                    select(Channel.paused).where(Channel.id == uuid.UUID(incoming["channel_id"]))
                )
            )
        if row is None:
            return False
        trace, paused = row
        return bool(
            trace
            and trace.get("bot_handoff")
            and not (
                paused or channel_paused or trace.get("delivery") or trace.get("manager_takeover")
            )
        )

    async def run(
        self,
        *,
        tenant_id: uuid.UUID,
        conversation_id: uuid.UUID,
        text: str,
        channel: str = "web",
        sandbox: bool = False,
        channel_id: uuid.UUID | None = None,
        customer_external_id: str | None = None,
        external_id: str | None = None,
        media: list[dict[str, Any]] | None = None,
        page: dict[str, str] | None = None,
    ) -> TurnResult:
        incoming: ChatState = {
            "tenant_id": str(tenant_id),
            "conversation_id": str(conversation_id),
            "channel": channel,
            "sandbox": sandbox,
            "channel_id": str(channel_id) if channel_id else None,
            "customer_external_id": customer_external_id,
            "external_id": external_id,
            "media": media or [],
            "page": page,
            "messages": [
                HumanMessage(
                    text,
                    id=f"in:{external_id}" if external_id else None,
                    additional_kwargs={"at": time.time()},
                )
            ],
        }
        config: RunnableConfig = {"configurable": {"thread_id": str(conversation_id)}}
        durable = bool(channel_id and not sandbox)
        resume = durable and await self.resume_handoff(incoming, config)
        with llm_deadline(get_settings().llm_turn_budget):
            state = await self.graph.ainvoke(
                None if resume else incoming,
                config=config,
                durability="sync" if durable else "async",
            )
        return TurnResult(
            reply=state.get("reply"),
            human_mode=bool(state.get("human_mode")),
            intent=state.get("intent"),
            lang=state.get("lang"),
            trace=state.get("trace", []),
            usage=state.get("usage", []),
        )

    async def meter_checkpoint(self, conversation_id: uuid.UUID, message_id: uuid.UUID) -> str:
        checkpoint = await self.graph.aget_state(
            {"configurable": {"thread_id": str(conversation_id)}}
        )
        checkpoint_id = checkpoint.config.get("configurable", {}).get("checkpoint_id")
        if not isinstance(checkpoint_id, str) or checkpoint.values.get(
            "customer_message_id"
        ) != str(message_id):
            raise RuntimeError("не найдена контрольная точка доставленного ответа")
        return checkpoint_id

    async def meter_delivered(
        self,
        tenant_id: uuid.UUID,
        conversation_id: uuid.UUID,
        message_id: uuid.UUID,
        checkpoint_id: str,
    ) -> None:
        async with tenant_session(tenant_id) as session:
            incoming = await session.get(Message, message_id)
        stored = (incoming.trace or {}) if incoming is not None else {}
        if stored.get("delivery") != "sent":
            return
        checkpoint = await self.graph.aget_state(
            {"configurable": {"thread_id": str(conversation_id), "checkpoint_id": checkpoint_id}}
        )
        state = cast(ChatState, checkpoint.values)
        if state.get("customer_message_id") != str(message_id):
            raise RuntimeError("контрольная точка не совпадает с доставленным ответом")
        stamp = stored.get("sent_at") or checkpoint.created_at
        if stamp is None:
            raise RuntimeError("не найдено время доставленного ответа")
        await self.nodes.meter(
            {**state, **confirmed_delivery(state, stored)},
            delivered_at=datetime.fromisoformat(stamp),
        )

    async def remember_manager_reply(self, conversation_id: uuid.UUID, text: str) -> None:
        config: RunnableConfig = {"configurable": {"thread_id": str(conversation_id)}}
        if (await self.graph.aget_state(config)).values:
            await self.graph.aupdate_state(config, {"messages": [AIMessage(text)]}, as_node="meter")


_cached: tuple[tuple[Any, ...], Agent] | None = None


async def get_agent(
    llm: Annotated[LLM | None, Depends(get_llm)],
    ml: Annotated[MLClient, Depends(get_ml_client)],
    queue: Annotated[Queue, Depends(get_queue)],
    storage: Annotated[Storage, Depends(get_storage)],
) -> Agent:
    global _cached
    checkpointer = await get_checkpointer()
    key = (llm, ml, queue, storage, checkpointer)
    if _cached is None or any(a is not b for a, b in zip(_cached[0], key, strict=True)):
        deps = AgentDeps(llm=llm, ml=ml, queue=queue, storage=storage)
        _cached = (key, Agent(deps, checkpointer))
    return _cached[1]
