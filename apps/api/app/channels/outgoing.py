import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

from app.agent.guard import amounts
from app.agent.prompt import money
from app.channels.types import Button, ProductCard
from app.search.lang import KK_LETTERS, detect_lang

MAX_CARDS = 3
WEB_CARDS = 4
MAX_PAYLOAD_BYTES = 64
ORDER_TITLE = {"ru": "Заказать", "kk": "Тапсырыс беру"}
ORDER_TEXT = {"ru": "Хочу заказать {sku}", "kk": "{sku} тапсырыс бергім келеді"}
PAYLOAD = re.compile(r"^order:(ru|kk):(.+)$")
MIN_WORD = 3
WORD_RE = re.compile(r"[a-zа-яёәғқңөұүһі]+", re.IGNORECASE)
DIGIT_RE = re.compile(r"\d+")
SPLIT_RE = re.compile(r"[\n!?]+|\.\s+")
ABBR = ("шт", "тыс", "арт", "тг")
RU_LETTERS = frozenset("цщъэюя")
KK_CASE = (
    "менен",
    "бенен",
    "пенен",
    "дағы",
    "дегі",
    "тағы",
    "тегі",
    "нда",
    "нде",
    "ның",
    "нің",
    "дың",
    "дің",
    "тың",
    "тің",
    "дан",
    "ден",
    "тан",
    "тен",
    "нан",
    "нен",
    "мен",
    "бен",
    "пен",
    "ға",
    "ге",
    "қа",
    "ке",
    "да",
    "де",
    "та",
    "те",
    "ны",
    "ні",
    "ды",
    "ді",
    "ты",
    "ті",
    "на",
    "не",
)
KK_POSS = ("ыңыз", "іңіз", "ңыз", "ңіз", "сы", "сі", "ым", "ім", "ың", "ің", "ы", "і")
KK_PLURAL = ("лар", "лер", "дар", "дер", "тар", "тер")
RU_ENDINGS = (
    "иями",
    "ями",
    "ами",
    "иях",
    "ях",
    "ах",
    "ого",
    "его",
    "ому",
    "ему",
    "ыми",
    "ими",
    "ией",
    "ием",
    "ей",
    "ой",
    "ия",
    "ие",
    "ии",
    "ию",
    "ий",
    "ый",
    "ая",
    "яя",
    "ое",
    "ее",
    "ые",
    "ых",
    "их",
    "ую",
    "юю",
    "ов",
    "ев",
    "ом",
    "ем",
    "ам",
    "ям",
    "ым",
    "им",
    "а",
    "я",
    "о",
    "е",
    "у",
    "ю",
    "ы",
    "и",
    "ь",
    "й",
)
RU_FLEETING = ("шек", "ток", "чек", "бок", "нок")
RU_STRONG_ENDINGS = RU_ENDINGS[:33]


def order_button(sku: str | None, lang: str | None) -> Button | None:
    if not sku:
        return None
    code = "kk" if lang == "kk" else "ru"
    payload = f"order:{code}:{sku}"
    if len(payload.encode()) > MAX_PAYLOAD_BYTES:
        return None
    return Button(title=ORDER_TITLE[code], payload=payload)


def button_text(payload: str) -> str | None:
    match = PAYLOAD.match(payload)
    return ORDER_TEXT[match[1]].format(sku=match[2]) if match else None


@dataclass(frozen=True)
class _ProductSpec:
    id: str
    index: int
    stems: frozenset[str]
    numbers: frozenset[str]
    sku_re: re.Pattern[str] | None
    price: int | None
    raw_name: str


@dataclass(frozen=True)
class _SegMatch:
    spec: _ProductSpec
    pos: int
    by_words: bool
    by_direct: bool


def _is_kk(text: str) -> bool:
    folded = text.casefold()
    return any(ch in KK_LETTERS for ch in folded) or detect_lang(text) == "kk"


def _strip_once(word: str, suffixes: tuple[str, ...]) -> tuple[str, str | None]:
    for suffix in suffixes:
        if word.endswith(suffix) and len(word) - len(suffix) >= MIN_WORD:
            return word[: -len(suffix)], suffix
    return word, None


def _has_kk_plural(word: str) -> bool:
    stem, _ = _strip_once(word, (*KK_CASE, "сын", "сін", "ын", "ін"))
    stem, _ = _strip_once(stem, KK_POSS)
    return any(stem.endswith(p) and len(stem) - len(p) >= MIN_WORD for p in KK_PLURAL)


def _stem_kk(word: str) -> str:
    stem, case = _strip_once(word, (*KK_CASE, "сын", "сін", "ын", "ін"))
    stem, poss = _strip_once(stem, KK_POSS)
    stem, _ = _strip_once(stem, KK_PLURAL)
    if stem.endswith("ғ"):
        stem = stem[:-1] + "қ"
    elif stem.endswith("г") and ((case and case[0] in "аеыі") or (poss and poss[0] in "ыі")):
        stem = stem[:-1] + "к"
    return stem


def _stem_ru(word: str) -> str:
    stem, suffix = _strip_once(word, RU_ENDINGS)
    if suffix is None and len(word) >= 5 and word.endswith(RU_FLEETING):
        return word[:-2] + "к"
    return stem


def _stem(word: str, *, kk: bool) -> str:
    w = word.casefold().replace("ё", "е")
    if len(w) <= MIN_WORD:
        return w
    letters = set(w)
    if letters & KK_LETTERS or _has_kk_plural(w):
        return _stem_kk(w)
    if kk and not (letters & RU_LETTERS) and not w.endswith(RU_STRONG_ENDINGS):
        return _stem_kk(w)
    return _stem_ru(w)


def _segments(reply: str) -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []
    start = 0
    for m in SPLIT_RE.finditer(reply):
        if m.group(0).startswith("."):
            prefix = reply[start : m.start()].casefold()
            if any(
                prefix.endswith(abbr)
                and (len(prefix) == len(abbr) or not prefix[-len(abbr) - 1].isalpha())
                for abbr in ABBR
            ):
                continue
        part = reply[start : m.start()]
        if part.strip():
            out.append((start, part))
        start = m.end()
    if start < len(reply) and reply[start:].strip():
        out.append((start, reply[start:]))
    return out


def _compile_spec(index: int, item: dict[str, Any]) -> _ProductSpec:
    name = str(item.get("name") or "")
    kk = _is_kk(name)
    words = [w for w in WORD_RE.findall(name) if len(w) >= MIN_WORD]
    stems = frozenset(_stem(w, kk=kk) for w in words)
    sku = str(item["sku"]).strip() if item.get("sku") else ""
    sku_re = (
        re.compile(
            rf"(?<![a-zа-яёәғқңөұүһі0-9]){re.escape(sku)}(?![a-zа-яёәғқңөұүһі0-9])",
            re.IGNORECASE,
        )
        if sku
        else None
    )
    price = item.get("price")
    return _ProductSpec(
        id=str(item["id"]),
        index=index,
        stems=stems,
        numbers=frozenset(DIGIT_RE.findall(name)),
        sku_re=sku_re,
        price=int(price) if price is not None else None,
        raw_name=name.casefold(),
    )


def _segment_prices(segment: str, seg_start: int) -> dict[int, int]:
    prices: dict[int, int] = {}
    for amt in amounts(segment):
        pos = segment.find(amt.text)
        offset = seg_start + (pos if pos >= 0 else 0)
        if amt.value not in prices or offset < prices[amt.value]:
            prices[amt.value] = offset
    return prices


def _match_segment(seg_start: int, seg_text: str, specs: list[_ProductSpec]) -> list[_SegMatch]:
    kk = _is_kk(seg_text)
    seg_words: dict[str, int] = {}
    for m in WORD_RE.finditer(seg_text):
        word = m.group(0)
        if len(word) < MIN_WORD:
            continue
        stem = _stem(word, kk=kk)
        pos = seg_start + m.start()
        if stem not in seg_words or pos < seg_words[stem]:
            seg_words[stem] = pos
    seg_prices = _segment_prices(seg_text, seg_start)
    seg_numbers = frozenset(DIGIT_RE.findall(seg_text))
    seg_folded = seg_text.casefold()

    candidates: list[_SegMatch] = []
    for spec in specs:
        positions: list[int] = []
        by_words = False
        by_direct = False
        if spec.sku_re is not None:
            sku_m = spec.sku_re.search(seg_text)
            if sku_m is not None:
                positions.append(seg_start + sku_m.start())
                by_direct = True
        if spec.stems:
            if spec.stems <= seg_words.keys():
                positions.append(max(seg_words[s] for s in spec.stems))
                by_words = True
            if spec.price is not None and spec.price in seg_prices:
                matched = spec.stems & seg_words.keys()
                if matched:
                    positions.append(
                        max(seg_prices[spec.price], min(seg_words[s] for s in matched))
                    )
                    by_direct = True
        elif spec.raw_name and spec.raw_name in seg_folded:
            positions.append(seg_start + seg_folded.find(spec.raw_name))
            by_direct = True
        if positions:
            candidates.append(
                _SegMatch(spec=spec, pos=min(positions), by_words=by_words, by_direct=by_direct)
            )

    kept: list[_SegMatch] = []
    for cand in candidates:
        if cand.by_direct:
            kept.append(cand)
            continue
        shadowed = any(
            other is not cand
            and (
                (other.by_words and cand.spec.stems < other.spec.stems)
                or (
                    other.spec.stems == cand.spec.stems
                    and (
                        (
                            other.by_words
                            and bool(other.spec.numbers & seg_numbers)
                            and bool(cand.spec.numbers)
                            and not (cand.spec.numbers & seg_numbers)
                        )
                        or (
                            other.by_direct
                            and other.spec.price is not None
                            and other.spec.price in seg_prices
                            and cand.spec.price is not None
                            and cand.spec.price not in seg_prices
                        )
                    )
                )
            )
            for other in candidates
        )
        if not shadowed:
            kept.append(cand)
    return kept


def mentioned_products(
    reply: str, context: Iterable[dict[str, Any]], limit: int | None = MAX_CARDS
) -> list[str]:
    specs = [
        _compile_spec(i, item) for i, item in enumerate(context) if item.get("type") == "product"
    ]
    if not specs or not reply.strip():
        return []
    first_seen: dict[str, tuple[int, int]] = {}
    for seg_start, seg_text in _segments(reply):
        for match in _match_segment(seg_start, seg_text, specs):
            key = (match.pos, match.spec.index)
            pid = match.spec.id
            if pid not in first_seen or key < first_seen[pid]:
                first_seen[pid] = key
    ordered = sorted(first_seen, key=lambda pid: first_seen[pid])
    return ordered if limit is None else ordered[:limit]


def product_card(
    *, name: str, sku: str | None, price: int | None, images: Sequence[str], lang: str | None
) -> ProductCard:
    caption = name if price is None else f"{name}\n{money(price)}"
    button = order_button(sku, lang)
    image = next((url for url in images if url.startswith("https://")), None)
    return ProductCard(
        title=name, caption=caption, image_url=image, buttons=[button] if button else []
    )


def split_text(text: str, limit: int) -> list[str]:
    chunks = []
    rest = text.strip()
    while len(rest) > limit:
        cut = rest.rfind("\n", 0, limit)
        if cut <= 0:
            cut = rest.rfind(" ", 0, limit)
        if cut <= 0:
            cut = limit
        chunks.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    return [*chunks, rest] if rest else chunks


def clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"
