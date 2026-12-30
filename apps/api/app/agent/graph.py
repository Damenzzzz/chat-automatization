from typing import Any, Protocol

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph

from app.agent.state import ChatState

MAX_TOOL_HOPS = 3
MAX_RETRIES = 1
INTENT_ROUTES = {
    "product": "retrieve",
    "policy": "kb",
    "order": "order",
    "human": "handoff",
    "smalltalk": "respond",
    "offtopic": "respond",
}
NODES = (
    "ingest",
    "transcribe",
    "receive_photos",
    "guard_in",
    "gate",
    "look",
    "photo_reply",
    "understand",
    "retrieve",
    "kb",
    "order",
    "handoff",
    "respond",
    "tools",
    "guard_out",
    "fallback",
    "send",
    "meter",
)


class Node(Protocol):
    async def __call__(self, state: ChatState) -> dict[str, Any]: ...


def has_media(state: ChatState, kind: str) -> bool:
    return any(item.get("kind", "audio") == kind for item in state.get("media", []))


def after_ingest(state: ChatState) -> str:
    if state.get("duplicate") == "done":
        return END
    if state.get("duplicate") == "sent":
        return "meter"
    return "transcribe" if has_media(state, "audio") else after_transcribe(state)


def after_transcribe(state: ChatState) -> str:
    return "receive_photos" if has_media(state, "image") else "guard_in"


def to_understanding(state: ChatState) -> str:
    return "look" if has_media(state, "image") and not state.get("flagged") else "understand"


def after_guard_in(state: ChatState) -> str:
    if state.get("human_mode"):
        return END
    return to_understanding(state) if state.get("sandbox") else "gate"


def after_gate(state: ChatState) -> str:
    return "send" if state.get("paused") else to_understanding(state)


def after_look(state: ChatState) -> str:
    return "photo_reply" if state.get("photo_reply") else "understand"


def after_understand(state: ChatState) -> str:
    intent = state.get("intent", "")
    if intent == "order" and state.get("photo_outcome") == "product":
        return "retrieve"
    return INTENT_ROUTES.get(intent, "respond")


def after_lookup(state: ChatState) -> str:
    return "kb" if state.get("kb_query") else "respond"


def after_respond(state: ChatState) -> str:
    last = state["messages"][-1]
    wants_tool = bool(getattr(last, "tool_calls", None))
    tools_allowed = state.get("tool_hops", 0) < MAX_TOOL_HOPS and not state.get(
        "smalltalk_shortcut"
    )
    return "tools" if wants_tool and tools_allowed else "guard_out"


def after_check(state: ChatState) -> str:
    if state.get("check_ok"):
        return "send"
    return "respond" if state.get("retries", 0) < MAX_RETRIES else "fallback"


def build_graph(
    nodes: Any, checkpointer: BaseCheckpointSaver[Any] | None = None
) -> CompiledStateGraph[Any, Any, Any, Any]:
    g: StateGraph[ChatState, Any, Any, Any] = StateGraph(ChatState)
    for name in NODES:
        g.add_node(name, getattr(nodes, name))

    g.add_edge(START, "ingest")
    g.add_conditional_edges(
        "ingest", after_ingest, [END, "meter", "transcribe", "receive_photos", "guard_in"]
    )
    g.add_conditional_edges("transcribe", after_transcribe, ["receive_photos", "guard_in"])
    g.add_edge("receive_photos", "guard_in")
    g.add_conditional_edges("guard_in", after_guard_in, [END, "gate", "look", "understand"])
    g.add_conditional_edges("gate", after_gate, ["send", "look", "understand"])
    g.add_conditional_edges("look", after_look, ["photo_reply", "understand"])
    g.add_edge("photo_reply", "send")
    g.add_conditional_edges("understand", after_understand, sorted(set(INTENT_ROUTES.values())))
    for name in ("retrieve", "order"):
        g.add_conditional_edges(name, after_lookup, ["kb", "respond"])
    for name in ("kb", "handoff"):
        g.add_edge(name, "respond")
    g.add_conditional_edges("respond", after_respond, ["tools", "guard_out"])
    g.add_edge("tools", "respond")
    g.add_conditional_edges("guard_out", after_check, ["send", "respond", "fallback"])
    g.add_edge("fallback", "send")
    g.add_conditional_edges(
        "send", lambda state: END if state.get("reply") is None else "meter", [END, "meter"]
    )
    g.add_edge("meter", END)
    return g.compile(checkpointer=checkpointer)
