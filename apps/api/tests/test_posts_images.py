import io

import httpx
import pytest
from PIL import Image

from app.posts.images import (
    CARD_SIZE,
    MAX_UPLOAD_BYTES,
    ImageRejectedError,
    fetch_public_image,
    normalize_upload,
    render_card,
)


def picture(fmt: str = "PNG", size: tuple[int, int] = (1600, 1200)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, (200, 120, 140)).save(out, fmt)
    return out.getvalue()


def test_upload_is_reencoded_to_jpeg_and_shrunk() -> None:
    result = normalize_upload(picture("PNG", (4000, 3000)))
    image = Image.open(io.BytesIO(result))
    assert image.format == "JPEG"
    assert max(image.size) == 2160


@pytest.mark.parametrize(
    ("data", "code"),
    [
        (b"", "image_empty"),
        (b"%PDF-1.4 not an image", "image_invalid_type"),
        (picture("GIF"), "image_invalid_type"),
        (b"\xff" * (MAX_UPLOAD_BYTES + 1), "image_too_large"),
    ],
)
def test_upload_rejects_bad_files(data: bytes, code: str) -> None:
    with pytest.raises(ImageRejectedError, match=code):
        normalize_upload(data)


def test_card_has_instagram_size_with_and_without_photo() -> None:
    for photo in (picture(), None, b"broken"):
        card = render_card(
            name="Гүлдер шоғы «Әсем» — қызғылт пиондар және ақ раушандар, һәм іріктелген",
            price=32000,
            shop_name="Цветы Пион",
            photo=photo,
        )
        image = Image.open(io.BytesIO(card))
        assert (image.format, image.size) == ("JPEG", CARD_SIZE)


async def test_fetch_refuses_private_addresses() -> None:
    with pytest.raises(ImageRejectedError, match="image_unavailable"):
        await fetch_public_image("https://127.0.0.1/a.jpg")
    with pytest.raises(ImageRejectedError, match="image_unavailable"):
        await fetch_public_image("https://10.0.0.5/a.jpg")


async def test_fetch_reads_public_image_without_redirects() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/moved.jpg":
            return httpx.Response(302, headers={"Location": "https://10.0.0.5/x.jpg"})
        return httpx.Response(200, content=picture("JPEG"))

    transport = httpx.MockTransport(handler)
    data = await fetch_public_image("https://93.184.216.34/a.jpg", transport=transport)
    assert Image.open(io.BytesIO(data)).format == "JPEG"
    with pytest.raises(ImageRejectedError, match="image_unavailable"):
        await fetch_public_image("https://93.184.216.34/moved.jpg", transport=transport)
    assert len(seen) == 2
