import hashlib
import html
import json
import math
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

INVISIBLE = re.compile(r"[\u200b\u200c\u200d\ufeff\u00ad]+")
SPACES = re.compile(r"[\s\xa0\u2007\u202f]+")
TAGS = re.compile(r"<[^>]+>")
CURRENCY = re.compile(r"(?:теңге|тенге|kzt|тг\.?|₸)", re.IGNORECASE)
SHORT_T_SUFFIX = re.compile(r"(?<=[\d \xa0\u2007\u202f])т\.?$", re.IGNORECASE)
SPACE_THOUSANDS = re.compile(r"^([+-]?[1-9]\d{0,2}(?:[ \xa0\u2007\u202f]\d{3})+)([.,]\d*)?$")
APOS_THOUSANDS = re.compile(r"^([+-]?[1-9]\d{0,2}(?:'\d{3})+)([.,]\d*)?$")
URL = re.compile(r"https?://[^\s,;]+")
NO_STOCK = {"нет", "нет в наличии", "отсутствует", "-", "—", "жоқ", "жок"}
UNKNOWN_STOCK = {"есть", "да", "в наличии", "+", "бар", "под заказ"}
MORE_STOCK = re.compile(
    r"(?:(?:>|более\s+|свыше\s+)\s*\d+|\d+\s*\+)(?:\s*(?:шт\.?|штук|ед\.?|дана))?"
)
FRACTIONAL_STOCK = re.compile(r"-?\d+[.,]\d+\s*(?:шт\.?|штук|ед\.?|дана)?")
SCIENTIFIC_SKU = re.compile(r"^[+-]?\d+(?:[.,]\d+[eE][+-]?\d+|[eE][+-]\d+)$")
DASH_ONLY_SKU = re.compile(r"[\s\-\u2010-\u2015\u2212]+")
PRICE_RANGE = re.compile(
    r"(?:^|\s)(?:от|до|бастап|дейін|from|to)(?:\s|\d|$)|\d\s*[-–—/]\s*\d", re.IGNORECASE
)
MAX_PRICE = 9_223_372_036_854_775_807
MAX_STOCK = 2_147_483_647


class NormalizeError(ValueError):
    pass


def _bad_price(value: Any) -> str:
    return f"цена «{value}» не похожа на число — укажите цену цифрами, например 12990"


def _bad_stock(value: Any) -> str:
    return f"остаток «{value}» непонятен — укажите число штук, «есть» или «нет»"


def _fractional_stock(value: Any) -> str:
    return f"остаток «{value}» дробный — укажите целое число штук"


def _formula(where: str, value: str) -> str:
    return (
        f"в {where} формула «{value.strip()}» без результата — откройте файл в Excel, "
        "сохраните и загрузите снова или замените формулу числом"
    )


def is_blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not INVISIBLE.sub("", value).strip())


def clean_text(value: Any) -> str | None:
    if is_blank(value):
        return None
    text = html.unescape(TAGS.sub(" ", INVISIBLE.sub("", str(value))))
    text = SPACES.sub(" ", text).strip()
    return text or None


def clean_sku(value: Any) -> str | None:
    if isinstance(value, bool):
        raise NormalizeError(f"артикул «{value}» не похож на артикул — впишите его текстом")
    if isinstance(value, float):
        if not math.isfinite(value):
            raise NormalizeError(f"артикул «{value}» не похож на артикул — впишите его текстом")
        if value.is_integer():
            value = int(value)
    text = clean_text(value)
    if text is not None and SCIENTIFIC_SKU.fullmatch(text):
        raise NormalizeError(
            f"артикул в научной записи «{text}» — сделайте колонку артикулов текстовой "
            "и впишите артикулы заново"
        )
    return text


def sku_norm(sku: str | None) -> str | None:
    if sku is None:
        return None
    cleaned = INVISIBLE.sub("", sku)
    if not cleaned or DASH_ONLY_SKU.fullmatch(cleaned):
        return None
    return re.sub(r"[ \t\n\r\f\v-]+", "", cleaned).upper() or None


def name_hash(name: str) -> str:
    key = SPACES.sub(" ", name.lower().replace("ё", "е")).strip()
    return hashlib.sha256(key.encode()).hexdigest()


def _strip_currency(raw: str) -> tuple[str, bool]:
    text = INVISIBLE.sub("", raw).strip()
    without_t = SHORT_T_SUFFIX.sub("", text).strip()
    if without_t != text:
        return without_t, True
    stripped = re.sub(
        rf"^(?:{CURRENCY.pattern})\s*|\s*(?:{CURRENCY.pattern})$",
        "",
        text,
        count=1,
        flags=re.IGNORECASE,
    ).strip()
    return stripped, False


def _to_decimal(raw: str) -> tuple[Decimal, bool]:
    text, short_t = _strip_currency(raw)
    had_thousands = False
    if match := SPACE_THOUSANDS.fullmatch(text):
        text = SPACES.sub("", match.group(1)) + (match.group(2) or "")
        had_thousands = True
    elif match := APOS_THOUSANDS.fullmatch(text):
        text = match.group(1).replace("'", "") + (match.group(2) or "")
        had_thousands = True

    if "," in text and "." in text:
        decimal_sep = "," if text.rfind(",") > text.rfind(".") else "."
        thousands = "." if decimal_sep == "," else ","
        int_part, _, frac_part = text.partition(decimal_sep)
        if not re.fullmatch(rf"[+-]?[1-9]\d{{0,2}}(?:{re.escape(thousands)}\d{{3}})+", int_part):
            raise InvalidOperation(raw)
        text = int_part.replace(thousands, "") + "." + frac_part
    elif "," in text or "." in text:
        sep = "," if "," in text else "."
        if not had_thousands and re.fullmatch(
            rf"[+-]?[1-9]\d{{0,2}}(?:{re.escape(sep)}\d{{3}})+", text
        ):
            text = text.replace(sep, "")
        else:
            text = text.replace(",", ".")
    return Decimal(text), short_t


def parse_price(value: Any) -> int | None:
    if is_blank(value):
        return None
    if isinstance(value, bool):
        raise NormalizeError(_bad_price(value))
    if isinstance(value, str) and value.lstrip().startswith("="):
        raise NormalizeError(_formula("цене", value))
    try:
        if isinstance(value, int | float):
            amount, short_t = Decimal(str(value)), False
        else:
            amount, short_t = _to_decimal(str(value))
        if not amount.is_finite():
            raise NormalizeError(_bad_price(value))
        if amount < 0:
            raise NormalizeError(f"цена «{value}» меньше нуля — укажите цену без минуса")
        if short_t and amount < 1000:
            raise NormalizeError(
                f"цена «{value}» непонятна: «т» может значить тенге или тысячи — "
                "напишите сумму полностью, например 12990"
            )
        rounded = int(amount.quantize(Decimal(1), rounding=ROUND_HALF_UP))
    except InvalidOperation as exc:
        if isinstance(value, str) and PRICE_RANGE.search(value):
            raise NormalizeError(
                f"цена «{value}» — не одна точная сумма; укажите точную цену цифрами"
            ) from exc
        raise NormalizeError(_bad_price(value)) from exc
    if rounded > MAX_PRICE:
        raise NormalizeError(f"цена «{value}» слишком большая — проверьте, нет ли лишних цифр")
    return rounded


def parse_stock(value: Any) -> int | None:
    if is_blank(value):
        return None
    if isinstance(value, bool):
        raise NormalizeError(_bad_stock(value))
    if isinstance(value, int):
        number = value
    elif isinstance(value, float):
        if not math.isfinite(value):
            raise NormalizeError(_bad_stock(value))
        if not value.is_integer():
            raise NormalizeError(_fractional_stock(value))
        number = int(value)
    else:
        text = SPACES.sub(" ", INVISIBLE.sub("", str(value))).strip().lower()
        if text.startswith("="):
            raise NormalizeError(_formula("остатке", str(value)))
        if text in NO_STOCK:
            return 0
        if text in UNKNOWN_STOCK or MORE_STOCK.fullmatch(text):
            return None
        match = re.fullmatch(r"(-?\d+)(?:[.,]0+)?\s*(шт\.?|штук|ед\.?|дана)?", text)
        if match is None:
            if FRACTIONAL_STOCK.fullmatch(text):
                raise NormalizeError(_fractional_stock(value))
            raise NormalizeError(_bad_stock(value))
        number = int(match.group(1))
    if number < 0:
        raise NormalizeError(f"остаток «{value}» меньше нуля — укажите 0, если товара нет")
    if number > MAX_STOCK:
        raise NormalizeError(f"остаток «{value}» слишком большой — проверьте, нет ли лишних цифр")
    return number


def parse_images(value: Any) -> list[str]:
    if is_blank(value):
        return []
    return URL.findall(str(value))


def content_hash(
    name: str, description: str | None, category: str | None, attributes: dict[str, Any]
) -> str:
    payload = json.dumps(
        {"name": name, "description": description, "category": category, "attributes": attributes},
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode()).hexdigest()
