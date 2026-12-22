import re
from typing import Any, Literal

from pydantic import BaseModel

BASE_FIELDS = ("name", "sku", "price", "stock", "category", "description", "image_url")
ATTRIBUTE_PREFIX = "attributes."

SYNONYMS: dict[str | None, tuple[str, ...]] = {
    "name": (
        "наименование",
        "название",
        "товар",
        "наименование товара",
        "номенклатура",
        "name",
        "product",
        "title",
        "атауы",
        "тауар",
        "тауар атауы",
        "тауардың атауы",
        "өнім",
        "өнім атауы",
    ),
    "sku": (
        "артикул",
        "код",
        "код товара",
        "sku",
        "артикул производителя",
        "oem",
        "vendor code",
        "article",
        "part number",
        "штрихкод",
        "баркод",
        "артикулы",
        "коды",
        "тауар коды",
        "штрих коды",
    ),
    "price": (
        "цена",
        "цена тг",
        "цена тенге",
        "цена ₸",
        "стоимость",
        "розничная цена",
        "цена розница",
        "цена розничная",
        "цена со скидкой",
        "розница",
        "розничная",
        "price",
        "retail price",
        "баға",
        "бағасы",
        "бағасы тг",
        "бағасы ₸",
        "бағасы теңге",
        "бөлшек баға",
        "бөлшек бағасы",
        "құны",
    ),
    "stock": (
        "остаток",
        "остатки",
        "количество",
        "кол во",
        "наличие",
        "в наличии",
        "склад",
        "stock",
        "qty",
        "quantity",
        "қалдық",
        "қалдығы",
        "қалдықтар",
        "саны",
        "қоймада",
        "бар жоғы",
    ),
    "category": (
        "категория",
        "группа",
        "раздел",
        "вид",
        "category",
        "санат",
        "санаты",
        "тобы",
        "бөлім",
    ),
    "description": (
        "описание",
        "описание товара",
        "description",
        "сипаттама",
        "сипаттамасы",
        "толығырақ",
    ),
    "image_url": (
        "фото",
        "изображение",
        "картинка",
        "ссылка на фото",
        "фото товара",
        "image",
        "photo",
        "image url",
        "picture",
        "сурет",
        "суреті",
        "фотосурет",
    ),
    None: ("№", "#", "n", "п п", "№ п п", "no", "номер"),
}


def normalize_header(header: str) -> str:
    text = header.lower().replace("ё", "е")
    text = re.sub(r"[^\w₸№#]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


_LOOKUP = {normalize_header(s): field for field, values in SYNONYMS.items() for s in values}


def is_valid_field(field: str | None) -> bool:
    if field is None or field in BASE_FIELDS:
        return True
    return field.startswith(ATTRIBUTE_PREFIX) and len(field) > len(ATTRIBUTE_PREFIX)


class ColumnMapping(BaseModel):
    column: str
    field: str | None
    confidence: float
    samples: list[str] = []


class MappingProposal(BaseModel):
    columns: list[ColumnMapping]
    method: Literal["heuristic", "llm", "saved"]


BLANK_HEADER = re.compile(r"^колонка \d+(?: \d+)?$")
ITEM_PREFIXES = frozenset(
    {"тауар", "тауардың", "өнім", "өнімнің", "товар", "товара", "product", "item"}
)
SECONDARY_PRICE_WORDS = frozenset(
    {
        "опт",
        "оптом",
        "оптовая",
        "оптовые",
        "закуп",
        "закупка",
        "закупочная",
        "закупа",
        "себестоимость",
        "себест",
        "көтерме",
        "wholesale",
        "cost",
        "старая",
    }
)


def _match_synonym(norm: str) -> tuple[str | None, float] | None:
    if norm in _LOOKUP:
        return _LOOKUP[norm], 0.95
    tokens = norm.split()
    for synonym, field in _LOOKUP.items():
        if field and len(synonym) > 2 and (tokens[0] == synonym or norm.startswith(synonym + " ")):
            return field, 0.7
    return None


def _is_secondary_price(norm: str) -> bool:
    return bool(SECONDARY_PRICE_WORDS.intersection(norm.split())) or "без скидки" in norm


def _guess(header: str, has_samples: bool = True) -> tuple[str | None, float]:
    norm = normalize_header(header)
    if not norm:
        return None, 0.0
    if not has_samples and BLANK_HEADER.fullmatch(norm):
        return None, 0.0
    if norm in _LOOKUP:
        field, confidence = _LOOKUP[norm], 0.95
    else:
        tokens = norm.split()
        matched: tuple[str | None, float] | None = None
        if len(tokens) >= 2 and tokens[0] in ITEM_PREFIXES:
            sub = _match_synonym(" ".join(tokens[1:]))
            if sub is not None and sub[0] is not None:
                matched = (sub[0], min(sub[1], 0.85))
        if matched is None:
            matched = _match_synonym(norm)
        if matched is None:
            return ATTRIBUTE_PREFIX + norm, 0.4
        field, confidence = matched
    if field == "price" and _is_secondary_price(norm):
        confidence = min(confidence, 0.5)
    return field, confidence


_DATA_LIKE_CELL = re.compile(r"\d|:\s*\S")


def header_match_score(row: list[Any]) -> tuple[int, int]:
    """Count exact and total distinct catalog base fields in a candidate header row."""
    exact: set[str] = set()
    total: set[str] = set()
    for cell in row:
        if not isinstance(cell, str):
            continue
        field, confidence = _guess(cell)
        if field not in BASE_FIELDS or confidence < 0.7:
            continue
        if confidence < 0.9 and (_DATA_LIKE_CELL.search(cell) or len(cell.split()) > 4):
            continue
        total.add(field)
        if confidence >= 0.9:
            exact.add(field)
    return len(exact), len(total)


def known_field_matches(row: list[Any]) -> int:
    """Count distinct catalog base fields recognized in a candidate header row."""
    return header_match_score(row)[1]


def _samples(rows: list[list[Any]], index: int) -> list[str]:
    return [str(r[index]) for r in rows if index < len(r) and r[index] not in (None, "")][:5]


def enforce_unique(columns: list[ColumnMapping]) -> list[ColumnMapping]:
    best: dict[str, tuple[float, int]] = {}
    for i, col in enumerate(columns):
        if col.field in BASE_FIELDS and col.confidence > best.get(col.field, (-1.0, -1))[0]:
            best[col.field] = (col.confidence, i)
    result = []
    for i, col in enumerate(columns):
        if col.field in BASE_FIELDS and best[col.field][1] != i:
            norm = normalize_header(col.column)
            fallback = ATTRIBUTE_PREFIX + norm if norm else None
            col = col.model_copy(update={"field": fallback, "confidence": 0.3})
        result.append(col)
    return result


def heuristic_mapping(
    headers: list[str], rows: list[list[Any]], saved: dict[str, Any] | None = None
) -> MappingProposal:
    saved = saved or {}
    guesses = []
    for i, header in enumerate(headers):
        samples = _samples(rows, i)
        if header in saved and is_valid_field(saved[header]):
            guesses.append((header, saved[header], 1.0, samples))
        else:
            field, confidence = _guess(header, has_samples=bool(samples) or not rows)
            guesses.append((header, field, confidence, samples))

    columns = enforce_unique(
        [ColumnMapping(column=h, field=f, confidence=c, samples=s) for h, f, c, s in guesses]
    )
    method: Literal["heuristic", "saved"] = (
        "saved" if saved and all(h in saved for h in headers) else "heuristic"
    )
    return MappingProposal(columns=columns, method=method)


def validate_mapping(headers: list[str], mapping: dict[str, str | None]) -> list[str]:
    problems = [f"нет колонки «{c}»" for c in mapping if c not in headers]
    problems += [f"неизвестное поле «{f}»" for f in mapping.values() if not is_valid_field(f)]
    used = [f for f in mapping.values() if f in BASE_FIELDS]
    problems += [f"поле {f} назначено нескольким колонкам" for f in set(used) if used.count(f) > 1]
    if "name" not in used:
        problems.append("нужна колонка с названием товара (name)")
    return problems
