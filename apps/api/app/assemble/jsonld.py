import re
from dataclasses import dataclass, field
from typing import Any

from app.catalog.normalize import NormalizeError, parse_price

TAGS = re.compile(r"<[^>]+>")
BUSINESS = ("Organization", "LocalBusiness", "Store", "Business", "Shop")
DAYS = {
    "monday": "пн",
    "tuesday": "вт",
    "wednesday": "ср",
    "thursday": "чт",
    "friday": "пт",
    "saturday": "сб",
    "sunday": "вс",
}
MAX_PRODUCTS = 60
MAX_FAQ = 15


@dataclass
class FoundProduct:
    name: str
    price: int | None = None
    description: str | None = None
    category: str | None = None


@dataclass
class FoundArticle:
    kind: str
    title: str
    text: str


@dataclass
class Facts:
    products: list[FoundProduct] = field(default_factory=list)
    articles: list[FoundArticle] = field(default_factory=list)
    about: str | None = None


def _types(item: dict[str, Any]) -> set[str]:
    raw = item.get("@type")
    values = raw if isinstance(raw, list) else [raw]
    return {str(v).rsplit("/", 1)[-1] for v in values if v}


def _text(value: Any, limit: int = 1000) -> str | None:
    if isinstance(value, dict):
        value = value.get("name") or value.get("text") or value.get("@value")
    if isinstance(value, list):
        value = next((v for v in value if isinstance(v, str)), None)
    if not isinstance(value, str | int | float) or isinstance(value, bool):
        return None
    text = " ".join(TAGS.sub(" ", str(value)).split())
    return text[:limit] or None


def _strings(value: Any) -> list[str]:
    values = value if isinstance(value, list) else [value]
    return [t for v in values if (t := _text(v, 200))]


def offer_price(offers: Any) -> int | None:
    for offer in offers if isinstance(offers, list) else [offers]:
        if not isinstance(offer, dict):
            continue
        currency = str(offer.get("priceCurrency") or "KZT").upper()
        if currency != "KZT":
            continue
        raw = offer.get("price", offer.get("lowPrice"))
        if raw is None and isinstance(offer.get("priceSpecification"), dict):
            raw = offer["priceSpecification"].get("price")
        if raw is None or isinstance(raw, bool):
            continue
        try:
            price = parse_price(raw if isinstance(raw, int | float) else str(raw))
        except NormalizeError:
            continue
        if price:
            return price
    return None


def _address(value: Any) -> str | None:
    if isinstance(value, str):
        return _text(value, 300)
    if not isinstance(value, dict):
        return None
    parts = [
        _text(value.get(key), 200)
        for key in ("addressLocality", "streetAddress", "addressRegion", "postalCode")
    ]
    return ", ".join(p for p in parts if p) or None


def _hours(item: dict[str, Any]) -> list[str]:
    lines = _strings(item.get("openingHours"))
    specs = item.get("openingHoursSpecification")
    for spec in specs if isinstance(specs, list) else [specs]:
        if not isinstance(spec, dict):
            continue
        days = spec.get("dayOfWeek")
        names = [
            DAYS.get(str(d).rsplit("/", 1)[-1].lower(), str(d))
            for d in (days if isinstance(days, list) else [days])
            if d
        ]
        opens, closes = _text(spec.get("opens"), 10), _text(spec.get("closes"), 10)
        if opens and closes:
            lines.append(f"{', '.join(names)}: {opens}–{closes}".lstrip(": "))
    return lines


def _is_business(item: dict[str, Any], types: set[str]) -> bool:
    if types & {"Product", "Offer", "Person", "PostalAddress", "WebSite", "WebPage"}:
        return False
    if types & set(BUSINESS) or any(t.endswith(BUSINESS) for t in types):
        return True
    return any(key in item for key in ("address", "telephone", "openingHours"))


def facts_from(items: list[dict[str, Any]]) -> Facts:
    facts = Facts()
    seen_products: set[str] = set()
    seen_faq: set[str] = set()
    contacts: dict[str, list[str]] = {"address": [], "phone": [], "hours": []}
    for item in items:
        types = _types(item)
        if "Product" in types and len(facts.products) < MAX_PRODUCTS:
            name = _text(item.get("name"), 300)
            if name and name.casefold() not in seen_products:
                seen_products.add(name.casefold())
                facts.products.append(
                    FoundProduct(
                        name=name,
                        price=offer_price(item.get("offers")),
                        description=_text(item.get("description"), 1000),
                        category=_text(item.get("category"), 200),
                    )
                )
        if "FAQPage" in types:
            entities = item.get("mainEntity")
            for question in entities if isinstance(entities, list) else [entities]:
                if not isinstance(question, dict) or len(seen_faq) >= MAX_FAQ:
                    continue
                title = _text(question.get("name"), 200)
                answer = _text(question.get("acceptedAnswer"), 2000)
                if title and answer and title.casefold() not in seen_faq:
                    seen_faq.add(title.casefold())
                    facts.articles.append(FoundArticle("faq", title, answer))
        if _is_business(item, types):
            if address := _address(item.get("address")):
                contacts["address"].append(address)
            contacts["phone"] += _strings(item.get("telephone"))
            contacts["hours"] += _hours(item)
            if not facts.about:
                facts.about = _text(item.get("description"), 1000)
    unique = {key: list(dict.fromkeys(values)) for key, values in contacts.items()}
    if unique["address"]:
        facts.articles.append(FoundArticle("address", "Адрес", "; ".join(unique["address"][:3])))
    if unique["phone"]:
        facts.articles.append(FoundArticle("contacts", "Телефон", ", ".join(unique["phone"][:3])))
    if unique["hours"]:
        facts.articles.append(FoundArticle("hours", "Часы работы", "; ".join(unique["hours"][:7])))
    return facts
