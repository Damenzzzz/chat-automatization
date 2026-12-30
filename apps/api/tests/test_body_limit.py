from collections.abc import AsyncIterator

import pytest
from fastapi import FastAPI, UploadFile
from httpx import AsyncClient

from app.core.body_limit import MAX_BODY, PHOTO_PATHS, UPLOAD_PATHS, body_limit
from app.core.images import PHOTO_MAX_BYTES
from tests.conftest import RecordingQueue
from tests.route_helpers import api_routes


async def chunks(total: int) -> AsyncIterator[bytes]:
    yield b'{"phone": "'
    for _ in range(total // 65536 + 1):
        yield b"7" * 65536
    yield b'"}'


@pytest.mark.parametrize("path", ["/auth/request-code", "/demo/chat", "/webhooks/telegram/x"])
async def test_large_body_is_rejected_before_reading(client: AsyncClient, path: str) -> None:
    response = await client.post(
        path, content=b"{" + b" " * MAX_BODY, headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 413
    assert response.json()["detail"] == "body_too_large"


async def test_body_without_length_is_cut_off(client: AsyncClient) -> None:
    response = await client.post(
        "/auth/request-code", content=chunks(MAX_BODY), headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 413
    assert response.json()["detail"] == "body_too_large"


@pytest.mark.usefixtures("owner")
async def test_catalog_file_over_json_limit_is_accepted(
    client: AsyncClient, queue: RecordingQueue
) -> None:
    rows = "артикул;название;цена\n" + "A-1;Букет;1000\n" * (MAX_BODY // 20)
    assert len(rows.encode()) > MAX_BODY
    response = await client.post(
        "/catalog/uploads", files={"file": ("catalog.csv", rows.encode(), "text/csv")}
    )
    assert response.status_code == 201


def test_upload_routes_have_file_limit(app: FastAPI) -> None:
    takes_file = {
        route.path
        for route in api_routes(app)
        if any(f.field_info.annotation is UploadFile for f in route.dependant.body_params)
    }
    by_hand = {"/widget/{public_key}/photos"}
    assert takes_file | by_hand == {
        r.path for r in api_routes(app) if UPLOAD_PATHS.match(r.path) or PHOTO_PATHS.match(r.path)
    }


@pytest.mark.parametrize("path", ["/sandbox/photo", "/widget/key/photos"])
def test_photo_limit_leaves_room_for_the_largest_photo(path: str) -> None:
    assert PHOTO_MAX_BYTES < body_limit(path) < 2 * PHOTO_MAX_BYTES
