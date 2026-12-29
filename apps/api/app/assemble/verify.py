import re
from collections.abc import Iterable

from app.catalog.normalize import NormalizeError, parse_price
from app.tenders.analysis import normalized

NUMBER = re.compile(r"\d+(?:[ \xa0\u2007\u202f.,']\d+)*")
SEPARATORS = re.compile(r"[ \xa0\u2007\u202f.,']")
CENTS = re.compile(r"^(.*\d)[.,]\d{1,2}$")
PHONE = re.compile(
    r"(?<!\d)(?:\+\s?7|8|7)[\s\-()\xa0]*\d{3}[\s\-()\xa0]*\d{3}[\s\-\xa0]*\d{2}[\s\-\xa0]*\d{2}(?!\d)"
)
MIN_CHECKED = 10


def _phone(raw: str) -> str:
    return re.sub(r"\D", "", raw)[-10:]


def _amounts(token: str) -> set[int]:
    values = {int(SEPARATORS.sub("", token))}
    if match := CENTS.match(token):
        values.add(int(SEPARATORS.sub("", match.group(1))))
    try:
        price = parse_price(token)
    except NormalizeError:
        price = None
    if price is not None:
        values.add(price)
    return values


class Evidence:
    """Что действительно написано на страницах сайта: числа, суммы, телефоны, текст."""

    def __init__(self, texts: Iterable[str], prices: Iterable[int] = ()) -> None:
        self.text = normalized("\n".join(texts))
        self.phones: set[str] = set()
        self.amounts: set[int] = set(prices)
        self.numbers: set[int] = set(self.amounts)
        raw = self.text
        for match in PHONE.finditer(raw):
            self.phones.add(_phone(match.group()))
        for match in NUMBER.finditer(raw):
            token = match.group()
            found = _amounts(token)
            self.amounts |= found
            self.numbers |= found
            self.numbers |= {int(part) for part in SEPARATORS.split(token) if part}

    def has_price(self, value: int) -> bool:
        return value in self.amounts

    def mentions(self, text: str) -> bool:
        needle = normalized(text)
        return len(needle) >= 2 and needle in self.text

    def supports(self, text: str) -> bool:
        """Каждый телефон и каждое число от 10 в тексте должны быть на страницах."""
        rest = text
        for match in PHONE.finditer(text):
            if _phone(match.group()) not in self.phones:
                return False
            rest = rest.replace(match.group(), " ")
        for match in NUMBER.finditer(rest):
            token = match.group()
            candidates = _amounts(token)
            if max(candidates) < MIN_CHECKED:
                continue
            if not candidates & self.numbers:
                return False
        return True
