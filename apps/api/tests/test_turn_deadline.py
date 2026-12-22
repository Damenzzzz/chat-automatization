import time
from types import SimpleNamespace
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import get_settings
from app.llm import GeminiLLM
from tests.agent_helpers import make_agent, make_conversation
from tests.test_llm_gemini import FakeModels

TIMEOUT = 0.3
BUDGET = 1.5


async def no_sleep(delay: float) -> None:
    return None


async def test_hanging_model_stops_turn_within_budget(
    owner_engine: AsyncEngine, monkeypatch: Any
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "llm_turn_budget", BUDGET)
    models = FakeModels(*["hang"] * 50)
    llm = GeminiLLM(
        settings.model_copy(update={"llm_timeout": TIMEOUT, "llm_max_retries": 3}),
        client=SimpleNamespace(aio=SimpleNamespace(models=models)),
        sleep=no_sleep,
    )
    tenant_id, conversation_id = await make_conversation(owner_engine)
    agent, _ = await make_agent(llm)

    started = time.perf_counter()
    result = await agent.run(
        tenant_id=tenant_id, conversation_id=conversation_id, text="Есть розовые пионы?"
    )
    elapsed = time.perf_counter() - started

    print(f"turn-deadline attempts={len(models.calls)} elapsed={elapsed:.2f}s")
    assert result.reply
    assert models.calls
    assert len(models.calls) * TIMEOUT <= BUDGET + TIMEOUT
