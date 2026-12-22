import asyncio
import io
import zlib
from pathlib import Path

import httpx
from PIL import Image, ImageDraw, ImageFont, ImageOps, UnidentifiedImageError

from app.agent.prompt import money
from app.integrations.transport import UnsafeWebhookUrlError, resolve_target

FONTS = Path(__file__).resolve().parent / "fonts"
CARD_SIZE = (1080, 1350)
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
MAX_PIXELS = 40_000_000
MAX_SIDE = 2160
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}
FETCH_TIMEOUT = 5.0

PAPER = (255, 255, 255)
INK = (20, 33, 61)
STEEL = (74, 88, 113)
SKY = (0, 175, 202)
SUN = (255, 198, 41)
NIGHT = (27, 42, 107)
GLOW = (143, 230, 242)
LAYOUTS = ("sheet", "frame", "night")
MARGIN = 72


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


Color = tuple[int, int, int]
Font = ImageFont.FreeTypeFont


def _font(size: int, display: bool = True) -> Font:
    name = "Geologica-ExtraBold.ttf" if display else "GolosText-Medium.ttf"
    return ImageFont.truetype(str(FONTS / name), size)


def _clip(text: str, font: Font, width: int) -> str:
    if font.getlength(text) <= width:
        return text
    while text and font.getlength(text + "…") > width:
        text = text[:-1]
    return text.rstrip() + "…"


def _words(text: str, font: Font, width: int) -> list[str]:
    """Слова строки; слово шире строки режется с дефисом."""
    words: list[str] = []
    for word in text.split():
        while font.getlength(word) > width and len(word) > 1:
            cut = len(word) - 1
            while cut > 1 and font.getlength(word[:cut] + "-") > width:
                cut -= 1
            words.append(word[:cut] + "-")
            word = word[cut:]
        words.append(word)
    return words


def _wrap(text: str, font: Font, width: int, max_lines: int) -> tuple[list[str], bool]:
    lines: list[str] = []
    current = ""
    for word in _words(text, font, width):
        candidate = f"{current} {word}" if current else word
        if font.getlength(candidate) <= width:
            current = candidate
            continue
        lines.append(current)
        current = word
        if len(lines) == max_lines:
            lines[-1] = _clip(lines[-1] + " " + word, font, width)
            return lines, False
    if current:
        lines.append(current)
    return lines, True


def _fit(text: str, sizes: tuple[int, ...], width: int, max_lines: int) -> tuple[Font, list[str]]:
    """Крупнейший кегль, при котором текст влезает целиком; иначе мелкий с многоточием."""
    for size in sizes:
        font = _font(size)
        lines, whole = _wrap(text, font, width, max_lines)
        if whole:
            return font, lines
    font = _font(sizes[-1])
    return font, _wrap(text, font, width, max_lines)[0]


def _leading(font: Font) -> int:
    return round(font.size * 1.18)


def _lines(
    draw: ImageDraw.ImageDraw, xy: tuple[int, int], lines: list[str], font: Font, fill: Color
) -> int:
    x, y = xy
    for line in lines:
        draw.text((x, y), line, font=font, fill=fill, anchor="la")
        y += _leading(font)
    return y


def _price_font(price: str, width: int, start: int) -> Font:
    size = start
    font = _font(size)
    while font.getlength(price) > width and size > 36:
        size -= 4
        font = _font(size)
    return font


def _tag_height(font: Font, pad_y: int) -> int:
    _, top, _, bottom = font.getbbox("0₸", anchor="ls")
    return round(bottom - top) + 2 * pad_y


def _tag(
    draw: ImageDraw.ImageDraw,
    xy: tuple[int, int],
    text: str,
    font: Font,
    fill: Color,
    ink: Color,
    pad: tuple[int, int] = (34, 24),
) -> None:
    x, y = xy
    _, top, _, bottom = font.getbbox("0₸" + text, anchor="ls")
    height = round(bottom - top) + 2 * pad[1]
    width = round(font.getlength(text)) + 2 * pad[0]
    draw.rounded_rectangle((x, y, x + width, y + height), radius=min(24, height // 2), fill=fill)
    draw.text((x + pad[0], y + pad[1] - top), text, font=font, fill=ink, anchor="ls")


def _photo(picture: Image.Image, size: tuple[int, int]) -> Image.Image:
    return ImageOps.fit(picture, size, method=Image.Resampling.LANCZOS, centering=(0.5, 0.45))


def _sheet(
    card: Image.Image, picture: Image.Image, name: str, price: str | None, shop: str
) -> None:
    """Фото на всю карточку, снизу белый лист со скруглением, как лист кабинета."""
    width, height = CARD_SIZE
    inner = width - 2 * MARGIN
    title_font, title = _fit(name, (76, 68, 60, 52), inner, 3)
    price_font = _price_font(price, inner - 68, 72) if price else None
    sheet_h = 60 + len(title) * _leading(title_font) + 52
    if price_font is not None:
        sheet_h += _tag_height(price_font, 24) + 28
    top = height - sheet_h
    card.paste(_photo(picture, (width, top + 72)), (0, 0))
    draw = ImageDraw.Draw(card)
    draw.rounded_rectangle((0, top, width + 96, height + 96), radius=72, fill=PAPER)
    shop_font = _font(36, display=False)
    _tag(draw, (48, 48), _clip(shop, shop_font, inner), shop_font, PAPER, INK, (24, 18))
    y = _lines(draw, (MARGIN, top + 60), title, title_font, INK)
    if price_font is not None and price:
        _tag(draw, (MARGIN, y + 20), price, price_font, SUN, INK)


def _framed(
    card: Image.Image,
    picture: Image.Image,
    name: str,
    price: str | None,
    shop: str,
    colors: tuple[Color, Color, Color],
) -> None:
    """Фото со скруглением на цветном поле, название и цена под ним."""
    background, ink, muted = colors
    width, height = CARD_SIZE
    inner = width - 2 * MARGIN
    edge = 48
    draw = ImageDraw.Draw(card)
    draw.rectangle((0, 0, width, height), fill=background)
    title_font, title = _fit(name, (64, 58, 52, 46), inner, 2)
    price_font = _price_font(price, inner - 68, 64) if price else None
    shop_font = _font(36, display=False)
    text_h = 40 + len(title) * _leading(title_font) + 24 + round(shop_font.size) + edge
    if price_font is not None:
        text_h += _tag_height(price_font, 24) + 24
    photo_h = height - edge - text_h
    mask = Image.new("L", (width - 2 * edge, photo_h), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, width - 2 * edge - 1, photo_h - 1), radius=40, fill=255
    )
    card.paste(_photo(picture, mask.size), (edge, edge), mask)
    y = _lines(draw, (MARGIN, edge + photo_h + 40), title, title_font, ink)
    if price_font is not None and price:
        _tag(draw, (MARGIN, y + 20), price, price_font, SUN, INK)
    draw.text(
        (MARGIN, height - edge),
        _clip(shop, shop_font, inner),
        font=shop_font,
        fill=muted,
        anchor="ls",
    )


def _plain(card: Image.Image, name: str, price: str | None, shop: str) -> None:
    """Без фото: крупное название на небе, солнце в углу, цена на белой плашке."""
    width, height = CARD_SIZE
    inner = width - 2 * MARGIN
    draw = ImageDraw.Draw(card)
    draw.rectangle((0, 0, width, height), fill=SKY)
    draw.ellipse((width - 330, -250, width + 250, 330), fill=SUN)
    shop_font = _font(36, display=False)
    draw.text(
        (MARGIN, 120), _clip(shop, shop_font, width - 460), font=shop_font, fill=INK, anchor="ls"
    )
    title_font, title = _fit(name, (140, 120, 104, 90, 78, 68), inner, 5)
    price_font = _price_font(price, inner - 68, 80) if price else None
    bottom = height - MARGIN
    if price_font is not None:
        bottom -= _tag_height(price_font, 24) + 40
    y = max(bottom - len(title) * _leading(title_font), 200)
    _lines(draw, (MARGIN, y), title, title_font, INK)
    if price_font is not None and price:
        _tag(
            draw,
            (MARGIN, height - MARGIN - _tag_height(price_font, 24)),
            price,
            price_font,
            PAPER,
            INK,
        )


def render_card(
    *,
    name: str,
    price: int | None,
    shop_name: str,
    photo: bytes | None = None,
    layout: str | None = None,
) -> bytes:
    """Карточка 1080×1350 из данных каталога. Цена — только переданная, из базы.

    С фото — одна из композиций `LAYOUTS`; без `layout` она выбирается по названию:
    лента выглядит разнообразно, а один товар всегда рисуется одинаково.
    """
    card = Image.new("RGB", CARD_SIZE, PAPER)
    shop = " ".join(shop_name.split())
    name = " ".join(name.split()) or shop
    price_text = money(price) if price is not None else None
    picture: Image.Image | None = None
    if photo:
        try:
            picture = _open(photo)
        except ImageRejectedError:
            picture = None
    if picture is None:
        _plain(card, name, price_text, shop)
        return _jpeg(card)
    chosen = layout if layout in LAYOUTS else LAYOUTS[zlib.crc32(name.encode()) % len(LAYOUTS)]
    if chosen == "sheet":
        _sheet(card, picture, name, price_text, shop)
    elif chosen == "frame":
        _framed(card, picture, name, price_text, shop, (SKY, INK, INK))
    else:
        _framed(card, picture, name, price_text, shop, (NIGHT, PAPER, GLOW))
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
