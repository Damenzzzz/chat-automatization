import io

import httpx
import pytest
from PIL import Image

from app.core.images import ImageRejectedError
from app.posts.images import (
    CARD_SIZE,
    LAYOUTS,
    MAX_UPLOAD_BYTES,
    _font,
    _wrap,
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


LONG_KK = "Гүлдер шоғы «Әсем» — қызғылт пиондар және ақ раушандар, һәм іріктелген жасыл бұтақтар"


@pytest.mark.parametrize("layout", [*LAYOUTS, None])
@pytest.mark.parametrize("photo", [picture(), picture("JPEG", (600, 1400)), None, b"broken"])
def test_card_has_instagram_size_for_every_layout(layout: str | None, photo: bytes | None) -> None:
    card = render_card(
        name=LONG_KK,
        price=1_249_990,
        shop_name="Өнер мен гүлдер дүкені",
        photo=photo,
        layout=layout,
    )
    image = Image.open(io.BytesIO(card))
    assert (image.format, image.size) == ("JPEG", CARD_SIZE)


def test_card_without_price_and_with_odd_names() -> None:
    for name in ("", "Электрогенераторнаяустановкадизельнаясверхмощная" * 3, "Мы   открылись"):
        card = render_card(name=name, price=None, shop_name="  Ұлы Дала  ", photo=picture())
        assert Image.open(io.BytesIO(card)).size == CARD_SIZE


def test_auto_layout_is_stable_for_one_product() -> None:
    first = render_card(name="Пионы", price=32000, shop_name="Цветы Пион", photo=picture())
    second = render_card(name="Пионы", price=32000, shop_name="Цветы Пион", photo=picture())
    assert first == second


def test_fonts_have_kazakh_letters_and_tenge() -> None:
    for display in (True, False):
        font = _font(40, display=display)
        missing = font.getmask("\U0010fffd").getbbox()
        for char in "әғқңөұүһіӘҒҚҢӨҰҮҺІ₸":
            assert font.getmask(char).getbbox() != missing, char


def test_wrap_keeps_every_line_inside_width() -> None:
    font = _font(76)
    for text in (LONG_KK, "Электрогенераторнаяустановкадизельнаясверхмощная"):
        lines, _ = _wrap(text, font, 600, 3)
        assert 1 <= len(lines) <= 3
        assert all(font.getlength(line) <= 600 for line in lines)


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
