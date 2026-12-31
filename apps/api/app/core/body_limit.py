"""Предел тела запроса до разбора: FastAPI читает JSON и файлы целиком раньше проверки входа."""

import re

from fastapi import HTTPException, status
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import get_settings
from app.core.images import PHOTO_MAX_BYTES
from app.tenders.documents import MAX_BYTES as DOCUMENT_BYTES

MAX_BODY = 2 * 1024 * 1024
FORM_OVERHEAD = 1024 * 1024
UPLOAD_PATHS = re.compile(r"^/(catalog/uploads|tenders/documents|posts/[^/]+/image/upload)$")
PHOTO_PATHS = re.compile(r"^/(sandbox/photo|widget/[^/]+/photos|products/[^/]+/photo)$")
TOO_LARGE = "body_too_large"


def body_limit(path: str) -> int:
    if UPLOAD_PATHS.match(path):
        return max(get_settings().catalog_max_upload_bytes, DOCUMENT_BYTES) + FORM_OVERHEAD
    if PHOTO_PATHS.match(path):
        return PHOTO_MAX_BYTES + FORM_OVERHEAD
    return MAX_BODY


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = body_limit(scope["path"])
        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            response = JSONResponse(
                {"detail": TOO_LARGE}, status_code=status.HTTP_413_CONTENT_TOO_LARGE
            )
            await response(scope, receive, send)
            return
        read = 0

        async def limited() -> Message:
            nonlocal read
            message = await receive()
            read += len(message.get("body", b""))
            if read > limit:
                raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, TOO_LARGE)
            return message

        await self.app(scope, limited, send)
