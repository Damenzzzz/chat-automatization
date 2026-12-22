import asyncio
import io
from pathlib import Path

import httpx
from PIL import Image, ImageDraw, ImageFont, ImageOps, UnidentifiedImageError

from app.agent.prompt import money
from app.integrations.transport import UnsafeWebhookUrlError, resolve_target

FONTS = Path(__file__).resolve().parent.parent / "billing" / "fonts"
CARD_SIZE = (1080, 1350)
PHOTO_HEIGHT = 960
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
MAX_PIXELS = 40_000_000
MAX_SIDE = 2160
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}
FETCH_TIMEOUT = 5.0

PAPER = (250, 247, 242)
INK = (31, 41, 55)
MUTED = (107, 114, 128)
PLAIN_TOP = (234, 226, 214)


class ImageRejectedError(ValueError):
    pass


def _open(data: bytes) -> Image.Image:
    if not data:
        raise ImageRejectedError("image_empty")
    if len(data) > MAX_UPLOAD_BYTES:
        raise ImageRejectedError("image_too_large")
    try:
        with Image.open(io.BytesIO(data)) as probe:
            fmt = probe.format
            width, height = probe.size
            probe.verify()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, SyntaxError):
        raise ImageRejectedError("image_invalid_type") from None
    if fmt not in ALLOWED_FORMATS:
        raise ImageRejectedError("image_invalid_type")
    if width * height > MAX_PIXELS:
        raise ImageRejectedError("image_too_large")
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except (OSError, Image.DecompressionBombError):
        raise ImageRejectedError("image_invalid_type") from None
    return ImageOps.exif_transpose(image).convert("RGB")


def _jpeg(image: Image.Image) -> bytes:
    out = io.BytesIO()
    image.save(out, "JPEG", quality=88, optimize=True)
    return out.getvalue()


def normalize_upload(data: bytes) -> bytes:
    """Проверяет тип и размер, убирает метаданные, сохраняет JPEG: Instagram берёт только его."""
    image = _open(data)
    image.thumbnail((MAX_SIDE, MAX_SIDE))
    return _jpeg(image)


def _font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    name = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
    return ImageFont.truetype(str(FONTS / name), size)


def _wrap(text: str, font: ImageFont.FreeTypeFont, width: int, max_lines: int) -> list[str]:
    lines: list[str] = []
    current = ""
    for word in text.split():
        candidate = f"{current} {word}".strip()
        if font.getlength(candidate) <= width:
            current = candidate
            continue
        if current:
            lines.append(current)
        current = word
        if len(lines) == max_lines:
            break
    if current and len(lines) < max_lines:
        lines.append(current)
    if len(lines) == max_lines and " ".join(lines) != " ".join(text.split()):
        last = lines[-1]
        while last and font.getlength(last + "…") > width:
            last = last[:-1]
        lines[-1] = last.rstrip() + "…"
    return lines


def render_card(
    *, name: str, price: int | None, shop_name: str, photo: bytes | None = None
) -> bytes:
    """Карточка 1080×1350 из данных каталога: фото сверху, название и цена снизу."""
    card = Image.new("RGB", CARD_SIZE, PAPER)
    width = CARD_SIZE[0]
    picture: Image.Image | None = None
    if photo:
        try:
            picture = _open(photo)
        except ImageRejectedError:
            picture = None
    if picture is not None:
        card.paste(ImageOps.fit(picture, (width, PHOTO_HEIGHT)), (0, 0))
    else:
        top = ImageDraw.Draw(card)
        top.rectangle((0, 0, width, PHOTO_HEIGHT), fill=PLAIN_TOP)
        shop_font = _font(64, bold=True)
        shop_lines = _wrap(shop_name, shop_font, width - 160, 3)
        y = PHOTO_HEIGHT // 2 - len(shop_lines) * 40
        for line in shop_lines:
            top.text((width // 2, y), line, font=shop_font, fill=INK, anchor="mt")
            y += 80

    draw = ImageDraw.Draw(card)
    margin = 72
    y = PHOTO_HEIGHT + 48
    title_font = _font(52, bold=True)
    for line in _wrap(name, title_font, width - 2 * margin, 2):
        draw.text((margin, y), line, font=title_font, fill=INK)
        y += 66
    if price is not None:
        draw.text((margin, y + 12), money(price), font=_font(64, bold=True), fill=INK)
    if picture is not None:
        draw.text(
            (width - margin, CARD_SIZE[1] - 48),
            shop_name[:60],
            font=_font(30),
            fill=MUTED,
            anchor="rs",
        )
    return _jpeg(card)


async def fetch_public_image(
    url: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> bytes:
    """Фото товара по ссылке из каталога: только публичные адреса, без редиректов, до 8 МБ."""
    try:
        async with asyncio.timeout(FETCH_TIMEOUT):
            original, ip = await resolve_target(url)
            request = httpx.Request(
                "GET",
                original.copy_with(host=ip),
                headers={"Host": original.netloc.decode("ascii"), "Accept": "image/*"},
                extensions={
                    "sni_hostname": original.raw_host.decode("ascii").removesuffix("."),
                    "timeout": httpx.Timeout(FETCH_TIMEOUT).as_dict(),
                },
            )
            async with transport or httpx.AsyncHTTPTransport(trust_env=False) as connection:
                response = await connection.handle_async_request(request)
                try:
                    if response.status_code != 200:
                        raise ImageRejectedError("image_unavailable")
                    chunks: list[bytes] = []
                    size = 0
                    stream = response.stream
                    if not isinstance(stream, httpx.AsyncByteStream):
                        raise ImageRejectedError("image_unavailable")
                    async for chunk in stream:
                        size += len(chunk)
                        if size > MAX_UPLOAD_BYTES:
                            raise ImageRejectedError("image_too_large")
                        chunks.append(chunk)
                finally:
                    await response.aclose()
    except UnsafeWebhookUrlError:
        raise ImageRejectedError("image_unavailable") from None
    except (TimeoutError, httpx.TimeoutException, httpx.TransportError, OSError):
        raise ImageRejectedError("image_unavailable") from None
    return b"".join(chunks)
