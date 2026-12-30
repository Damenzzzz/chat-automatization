import io

from PIL import Image, ImageOps, UnidentifiedImageError

ALLOWED_FORMATS = ("JPEG", "PNG", "WEBP")
MAX_PIXELS = 40_000_000
PHOTO_MAX_BYTES = 10 * 1024 * 1024
WHITE = (255, 255, 255)


class ImageRejectedError(ValueError):
    pass


def open_image(data: bytes, max_bytes: int) -> Image.Image:
    """Тип — по содержимому, размер в пикселях — до распаковки."""
    if not data:
        raise ImageRejectedError("image_empty")
    if len(data) > max_bytes:
        raise ImageRejectedError("image_too_large")
    try:
        with Image.open(io.BytesIO(data), formats=ALLOWED_FORMATS) as probe:
            width, height = probe.size
            probe.verify()
        if width * height > MAX_PIXELS:
            raise ImageRejectedError("image_too_large")
        source = Image.open(io.BytesIO(data), formats=ALLOWED_FORMATS)
        source.load()
        image: Image.Image = ImageOps.exif_transpose(source)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, SyntaxError):
        raise ImageRejectedError("image_invalid_type") from None
    if image.has_transparency_data:
        layer = image.convert("RGBA")
        image = Image.new("RGB", layer.size, WHITE)
        image.paste(layer, mask=layer.getchannel("A"))
    return image.convert("RGB")


def to_jpeg(image: Image.Image) -> bytes:
    image.info.clear()
    out = io.BytesIO()
    image.save(out, "JPEG", quality=88, optimize=True)
    return out.getvalue()
