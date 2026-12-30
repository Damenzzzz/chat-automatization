import asyncio
import json
import random
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import replace
from typing import Any

import httpx
import structlog
from google import genai
from google.genai import errors
from google.genai import types as gt
from pydantic import BaseModel, ValidationError

from app.core.config import Settings
from app.llm.deadline import time_left
from app.llm.pricing import UnknownModelError, cost_usd
from app.llm.types import (
    LLMError,
    LLMResponse,
    LLMSchemaError,
    Message,
    Tool,
    ToolCall,
    Usage,
)

log = structlog.get_logger()
_thinking_unsupported: set[str] = set()

Sleep = Callable[[float], Awaitable[None]]


def _cost(model: str, usage: Usage) -> object:
    try:
        return cost_usd(model, usage)
    except UnknownModelError:
        return None


def _is_retryable(exc: BaseException) -> bool:
    if isinstance(exc, errors.APIError):
        return exc.code == 429 or exc.code >= 500
    return isinstance(exc, TimeoutError | httpx.TransportError)


def _tool_response(m: Message) -> gt.Part:
    try:
        payload = json.loads(m.text)
    except ValueError:
        payload = {"result": m.text}
    if not isinstance(payload, dict):
        payload = {"result": payload}
    return gt.Part.from_function_response(name=m.tool_name or "", response=payload)


def _contents(messages: Sequence[Message]) -> tuple[str | None, list[gt.Content]]:
    system = "\n\n".join(m.text for m in messages if m.role == "system") or None
    contents: list[gt.Content] = []
    for m in messages:
        if m.role == "system":
            continue
        if m.role == "tool":
            part = _tool_response(m)
            last = contents[-1] if contents else None
            if last and last.role == "user" and last.parts and last.parts[0].function_response:
                last.parts.append(part)
            else:
                contents.append(gt.Content(role="user", parts=[part]))
            continue
        parts = [gt.Part.from_bytes(data=i.data, mime_type=i.mime_type) for i in m.images]
        parts += [gt.Part(text=m.text)] if m.text else []
        parts += [
            gt.Part(
                function_call=gt.FunctionCall(name=c.name, args=c.args, id=c.id),
                thought_signature=c.signature,
            )
            for c in m.tool_calls
        ]
        contents.append(gt.Content(role=m.role, parts=parts or [gt.Part(text="")]))
    return system, contents


def _usage(meta: gt.GenerateContentResponseUsageMetadata | None) -> Usage:
    if meta is None:
        return Usage()
    thought_tokens = meta.thoughts_token_count or 0
    return Usage(
        input_tokens=meta.prompt_token_count or 0,
        output_tokens=(meta.candidates_token_count or 0) + thought_tokens,
        cached_tokens=meta.cached_content_token_count or 0,
        thought_tokens=thought_tokens,
    )


def parse_response(
    model: str, response: gt.GenerateContentResponse, schema: type[BaseModel] | None
) -> LLMResponse:
    texts: list[str] = []
    calls: list[ToolCall] = []
    candidate = response.candidates[0] if response.candidates else None
    for part in (candidate.content.parts or []) if candidate and candidate.content else []:
        if part.function_call and part.function_call.name:
            fc = part.function_call
            calls.append(
                ToolCall(
                    name=fc.name or "",
                    args=dict(fc.args or {}),
                    id=fc.id,
                    signature=part.thought_signature,
                )
            )
        elif part.text and not part.thought:
            texts.append(part.text)
    text = "".join(texts)

    result = LLMResponse(
        model=model, text=text, tool_calls=calls, usage=_usage(response.usage_metadata)
    )
    if schema is None:
        return result
    try:
        return replace(result, parsed=schema.model_validate_json(text))
    except ValidationError as exc:
        raise LLMSchemaError(f"ответ не соответствует схеме {schema.__name__}", result) from exc


class GeminiLLM:
    def __init__(
        self, settings: Settings, client: Any = None, sleep: Sleep = asyncio.sleep
    ) -> None:
        self.timeout = settings.llm_timeout
        self.max_retries = settings.llm_max_retries
        self._sleep = sleep
        if client is None:
            api_key = (
                settings.gemini_api_key.get_secret_value() if settings.gemini_api_key else None
            )
            client = genai.Client(
                vertexai=settings.gemini_use_vertexai,
                api_key=api_key,
                http_options=gt.HttpOptions(timeout=int(self.timeout * 1000)),
            )
        self.client = client

    def _config(
        self,
        system: str | None,
        tools: Sequence[Tool] | None,
        schema: type[BaseModel] | None,
    ) -> gt.GenerateContentConfig:
        config = gt.GenerateContentConfig(
            system_instruction=system,
            automatic_function_calling=gt.AutomaticFunctionCallingConfig(disable=True),
        )
        if tools:
            config.tools = [
                gt.Tool(
                    function_declarations=[
                        gt.FunctionDeclaration(
                            name=t.name,
                            description=t.description,
                            parameters_json_schema=t.parameters,
                        )
                        for t in tools
                    ]
                )
            ]
        if schema is not None:
            config.response_mime_type = "application/json"
            config.response_json_schema = schema.model_json_schema()
        return config

    async def generate(
        self,
        model: str,
        messages: Sequence[Message],
        tools: Sequence[Tool] | None = None,
        response_schema: type[BaseModel] | None = None,
        thinking: str | None = None,
    ) -> LLMResponse:
        system, contents = _contents(messages)
        config = self._config(system, tools, response_schema)

        attempt = 0
        dropped = False
        while attempt <= self.max_retries:
            request_config = config
            if thinking and not dropped and model not in _thinking_unsupported:
                try:
                    level = gt.ThinkingLevel(thinking)
                except ValueError as exc:
                    raise LLMError(f"недопустимый уровень размышлений: {thinking}") from exc
                request_config = config.model_copy(
                    update={"thinking_config": gt.ThinkingConfig(thinking_level=level)}
                )
            left = time_left()
            if left is not None and left <= 0:
                log.warning("llm.out_of_time", model=model, attempt=attempt)
                raise LLMError(f"{model}: время хода на модель вышло")
            started = time.perf_counter()
            try:
                raw = await asyncio.wait_for(
                    self.client.aio.models.generate_content(
                        model=model, contents=contents, config=request_config
                    ),
                    timeout=self.timeout if left is None else min(self.timeout, left),
                )
            except Exception as exc:
                if (
                    request_config.thinking_config is not None
                    and isinstance(exc, errors.APIError)
                    and exc.code == 400
                ):
                    dropped = True
                    continue
                if not _is_retryable(exc) or attempt == self.max_retries:
                    log.warning("llm.error", model=model, attempt=attempt, error=repr(exc))
                    raise LLMError(f"{model}: {exc!r}") from exc
                delay = min(8.0, 0.5 * 2**attempt) * (0.5 + random.random() / 2)  # noqa: S311
                left = time_left()
                if left is not None and left <= delay:
                    log.warning("llm.error", model=model, attempt=attempt, error=repr(exc))
                    raise LLMError(f"{model}: {exc!r}") from exc
                log.info("llm.retry", model=model, attempt=attempt, delay=round(delay, 2))
                await self._sleep(delay)
                attempt += 1
                continue

            if dropped and model not in _thinking_unsupported:
                _thinking_unsupported.add(model)
                log.warning("llm.thinking_unsupported", model=model)
            result = parse_response(model, raw, response_schema)
            log.info(
                "llm.call",
                model=model,
                attempt=attempt,
                latency_ms=int((time.perf_counter() - started) * 1000),
                input_tokens=result.usage.input_tokens,
                output_tokens=result.usage.output_tokens,
                cached_tokens=result.usage.cached_tokens,
                thought_tokens=result.usage.thought_tokens,
                tool_calls=len(result.tool_calls),
                cost_usd=str(_cost(model, result.usage)),
            )
            return result
        raise AssertionError("unreachable")
