import io

import pytest
from PIL import Image

from app.core.images import MAX_PIXELS, ImageRejectedError, open_image, to_jpeg

LIMIT = 10 * 1024 * 1024


def encoded(image: Image.Image, fmt: str, **extra: object) -> bytes:
    out = io.BytesIO()
    image.save(out, fmt, **extra)
    return out.getvalue()


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_known_formats_become_jpeg(fmt: str) -> None:
    data = to_jpeg(open_image(encoded(Image.new("RGB", (40, 30), "red"), fmt), LIMIT))
    assert Image.open(io.BytesIO(data)).format == "JPEG"


@pytest.mark.parametrize("fmt", ["GIF", "BMP", "TIFF"])
def test_other_formats_are_rejected_by_content(fmt: str) -> None:
    with pytest.raises(ImageRejectedError, match="image_invalid_type"):
        open_image(encoded(Image.new("RGB", (40, 30)), fmt), LIMIT)


@pytest.mark.parametrize("data", [b"<svg onload=alert(1)>", b"\xff\xd8\xff\xe0broken", b"%PDF-1.7"])
def test_not_an_image(data: bytes) -> None:
    with pytest.raises(ImageRejectedError, match="image_invalid_type"):
        open_image(data, LIMIT)


def test_size_and_pixels_are_limited() -> None:
    with pytest.raises(ImageRejectedError, match="image_too_large"):
        open_image(b"x" * 11, 10)
    bomb = encoded(Image.new("1", (8000, MAX_PIXELS // 8000 + 1)), "PNG")
    assert len(bomb) < 100_000
    with pytest.raises(ImageRejectedError, match="image_too_large"):
        open_image(bomb, LIMIT)


def test_metadata_is_dropped_and_rotation_applied() -> None:
    exif = Image.Exif()
    exif[0x0112] = 6
    exif[0x010F] = "SecretPhone"
    exif.get_ifd(0x8825)[1] = "N"
    source = encoded(
        Image.new("RGB", (40, 20), "blue"), "JPEG", exif=exif, comment=b"SecretComment"
    )
    assert b"SecretPhone" in source and b"SecretComment" in source

    data = to_jpeg(open_image(source, LIMIT))

    image = Image.open(io.BytesIO(data))
    assert image.size == (20, 40)
    assert not image.getexif()
    assert b"Secret" not in data


def test_transparent_picture_gets_white_background() -> None:
    clear = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
    assert open_image(encoded(clear, "PNG"), LIMIT).getpixel((5, 5)) == (255, 255, 255)
