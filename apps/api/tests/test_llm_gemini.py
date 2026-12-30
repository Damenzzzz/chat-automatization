import asyncio
from types import SimpleNamespace
from typing import Any

import pytest
from google.genai import errors
from google.genai import types as gt
from pydantic import BaseModel
from structlog.testing import capture_logs

from app.core.config import get_settings
from app.llm import GeminiLLM, ImagePart, LLMError, Message, Tool, Usage
from app.llm.deadline import llm_deadline


def _response(*parts: gt.Part, prompt: int = 100, out: int = 20, cached: int = 40) -> Any:
    return gt.GenerateContentResponse(
        candidates=[gt.Candidate(content=gt.Content(role="model", parts=list(parts)))],
        usage_metadata=gt.GenerateContentResponseUsageMetadata(
            prompt_token_count=prompt,
            candidates_token_count=out,
            cached_content_token_count=cached,
            thoughts_token_count=5,
        ),
    )


class FakeModels:
    def __init__(self, *outcomes: Any) -> None:
        self.outcomes = list(outcomes)
        self.calls: list[dict[str, Any]] = []

    async def generate_content(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        if outcome == "hang":
            await asyncio.sleep(10)
        return outcome


def _llm(models: FakeModels, **overrides: Any) -> tuple[GeminiLLM, list[float]]:
    sleeps: list[float] = []

    async def sleep(delay: float) -> None:
        sleeps.append(delay)

    settings = get_settings().model_copy(update=overrides)
    client = SimpleNamespace(aio=SimpleNamespace(models=models))
    return GeminiLLM(settings, client=client, sleep=sleep), sleeps


USER = [Message("system", "Ты консультант."), Message("user", "Есть пионы?")]


async def test_text_and_usage() -> None:
    models = FakeModels(_response(gt.Part(text="Да, "), gt.Part(text="есть.")))
    llm, _ = _llm(models)

    with capture_logs() as logs:
        result = await llm.generate("gemini-3.5-flash-lite", USER)

    assert result.text == "Да, есть."
    assert result.usage == Usage(
        input_tokens=100, output_tokens=25, cached_tokens=40, thought_tokens=5
    )
    [call] = [event for event in logs if event["event"] == "llm.call"]
    assert (call["output_tokens"], call["thought_tokens"]) == (25, 5)
    assert call["cost_usd"] == "0.000082"
    config = models.calls[0]["config"]
    assert config.system_instruction == "Ты консультант."
    assert [c.role for c in models.calls[0]["contents"]] == ["user"]


async def test_tool_calls() -> None:
    call = gt.Part(function_call=gt.FunctionCall(name="search_products", args={"query": "пионы"}))
    models = FakeModels(_response(call))
    llm, _ = _llm(models)
    tool = Tool("search_products", "Поиск товаров", {"type": "object", "properties": {}})

    result = await llm.generate("gemini-3.5-flash-lite", USER, tools=[tool])

    assert result.tool_calls[0].name == "search_products"
    assert result.tool_calls[0].args == {"query": "пионы"}
    declared = models.calls[0]["config"].tools[0].function_declarations[0]
    assert declared.name == "search_products"


class Intent(BaseModel):
    intent: str
    lang: str


async def test_structured_output() -> None:
    models = FakeModels(_response(gt.Part(text='{"intent": "product", "lang": "ru"}')))
    llm, _ = _llm(models)

    result = await llm.generate("gemini-3.1-flash-lite", USER, response_schema=Intent)

    assert result.parsed == Intent(intent="product", lang="ru")
    assert models.calls[0]["config"].response_mime_type == "application/json"


async def test_invalid_structured_output_raises() -> None:
    llm, _ = _llm(FakeModels(_response(gt.Part(text="не json"))))
    with pytest.raises(LLMError):
        await llm.generate("gemini-3.1-flash-lite", USER, response_schema=Intent)


async def test_retries_429_and_5xx_with_backoff() -> None:
    models = FakeModels(
        errors.ClientError(429, {"error": {"message": "quota"}}),
        errors.ServerError(503, {"error": {"message": "overloaded"}}),
        _response(gt.Part(text="ok")),
    )
    llm, sleeps = _llm(models)

    result = await llm.generate("gemini-3.5-flash-lite", USER)

    assert result.text == "ok"
    assert len(models.calls) == 3
    assert len(sleeps) == 2 and sleeps[1] > sleeps[0] * 0.9


async def test_client_error_is_not_retried() -> None:
    models = FakeModels(errors.ClientError(400, {"error": {"message": "bad"}}))
    llm, sleeps = _llm(models)

    with pytest.raises(LLMError):
        await llm.generate("gemini-3.5-flash-lite", USER)
    assert len(models.calls) == 1 and sleeps == []


async def test_thinking_400_retries_without_config_and_remembers_model() -> None:
    model = "test-no-thinking"
    ok = _response(gt.Part(text="ok"))
    models = FakeModels(errors.ClientError(400, {"error": {"message": "bad thinking"}}), ok)
    llm, sleeps = _llm(models, llm_max_retries=0)
    other_models = FakeModels(ok, ok)
    other_llm, _ = _llm(other_models)

    with capture_logs() as logs:
        assert (await llm.generate(model, USER, thinking="low")).text == "ok"
        await other_llm.generate(model, USER, thinking="minimal")
        await other_llm.generate("gemini-3.6-flash", USER, thinking="medium")

    first, retry = models.calls
    assert first["config"].thinking_config.thinking_level == gt.ThinkingLevel.LOW
    assert retry["config"].thinking_config is None
    assert first["contents"] == retry["contents"]
    assert first["config"].model_dump(exclude={"thinking_config"}) == retry["config"].model_dump(
        exclude={"thinking_config"}
    )
    assert other_models.calls[0]["config"].thinking_config is None
    assert other_models.calls[1]["config"].thinking_config.thinking_level == gt.ThinkingLevel.MEDIUM
    assert sleeps == []
    assert [event["model"] for event in logs if event["event"] == "llm.thinking_unsupported"] == [
        model
    ]


async def test_second_thinking_400_fails_without_another_retry() -> None:
    error = errors.ClientError(400, {"error": {"message": "bad request"}})
    models = FakeModels(error, error)
    llm, sleeps = _llm(models)

    with pytest.raises(LLMError):
        await llm.generate("test-invalid-thinking-request", USER, thinking="low")

    assert len(models.calls) == 2 and sleeps == []
    assert models.calls[1]["config"].thinking_config is None

    models.outcomes.append(_response(gt.Part(text="ok")))
    await llm.generate("test-invalid-thinking-request", USER, thinking="low")
    assert models.calls[2]["config"].thinking_config.thinking_level == gt.ThinkingLevel.LOW


async def test_gives_up_after_max_retries() -> None:
    models = FakeModels(*[errors.ServerError(500, {"error": {"message": "x"}})] * 3)
    llm, _ = _llm(models, llm_max_retries=2)

    with pytest.raises(LLMError):
        await llm.generate("gemini-3.5-flash-lite", USER)
    assert len(models.calls) == 3


async def test_timeout_is_retried() -> None:
    models = FakeModels("hang", _response(gt.Part(text="ok")))
    llm, _ = _llm(models, llm_timeout=0.05)

    assert (await llm.generate("gemini-3.5-flash-lite", USER)).text == "ok"


async def test_tool_round_trip_keeps_thought_signature() -> None:
    call = gt.Part(
        function_call=gt.FunctionCall(name="get_product", args={"sku": "PN-001"}),
        thought_signature=b"sig-a",
    )
    models = FakeModels(_response(call), _response(gt.Part(text="32 000 ₸")))
    llm, _ = _llm(models)

    first = await llm.generate("gemini-3.5-flash-lite", USER)
    assert first.tool_calls[0].signature == b"sig-a"

    history = [
        *USER,
        Message("model", "", tool_calls=tuple(first.tool_calls)),
        Message("tool", '{"price": 32000}', tool_name="get_product"),
        Message("tool", "не json", tool_name="search_kb"),
    ]
    await llm.generate("gemini-3.5-flash-lite", history)

    contents = models.calls[1]["contents"]
    assert [c.role for c in contents] == ["user", "model", "user"]
    model_part = contents[1].parts[0]
    assert model_part.function_call.name == "get_product"
    assert model_part.thought_signature == b"sig-a"
    responses = [p.function_response for p in contents[2].parts]
    assert responses[0].name == "get_product"
    assert responses[0].response == {"price": 32000}
    assert responses[1].response == {"result": "не json"}


async def test_turn_deadline_stops_retries() -> None:
    models = FakeModels(*["hang"] * 10)
    llm, sleeps = _llm(models, llm_timeout=0.05, llm_max_retries=3)

    with llm_deadline(0.08), pytest.raises(LLMError):
        await llm.generate("gemini-3.5-flash-lite", USER)
    with llm_deadline(0.08), pytest.raises(LLMError, match="время хода"):
        await asyncio.sleep(0.1)
        await llm.generate("gemini-3.5-flash-lite", USER)

    assert len(models.calls) == 1
    assert sleeps == []


async def test_images_go_before_text_as_inline_bytes() -> None:
    models = FakeModels(_response(gt.Part(text="Букет.")))
    llm, _ = _llm(models)
    photo = ImagePart(b"jpeg-bytes")

    await llm.generate("gemini-3.5-flash-lite", [Message("user", "Что это?", images=(photo,))])

    [content] = models.calls[0]["contents"]
    image, words = content.parts
    assert (image.inline_data.data, image.inline_data.mime_type) == (b"jpeg-bytes", "image/jpeg")
    assert words.text == "Что это?"
    assert "jpeg-bytes" not in repr(photo)
