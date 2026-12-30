"""Цена в вопросе покупателя: «а подешевле?» и цена товара, которого сейчас нет."""

import re
from collections.abc import Iterable, Sequence
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage

from app.agent.prompt import money
from app.channels.outgoing import mentioned_products

CHEAPER = re.compile(
    r"подешевле|бюджетнее|\bдорого(?:вато)?\b|дешевле\s+(?:\w+\s+)?(?:есть|найд|не\s+найд)"
    r"|(?:есть|что|вариант\w*|покажи\w*)[^.!?]{0,30}дешевле|арзанырақ|арзандау|қымбат",
    re.I,
)
ASKS_PRICE = re.compile(
    r"сколько\s+(?:\w+\s+)?(?:сто[ия]т|будет|выйдет)|\bцен[аеуы]\b|поч[её]м|по\s+чём"
    r"|қанша\s+тұрады|баға|неше\s+теңге|қаншадан",
    re.I,
)


def priced(item: dict[str, Any]) -> bool:
    return item.get("type") == "product" and bool(item.get("price"))


def cheapest_shown(
    messages: Sequence[BaseMessage], context: Iterable[dict[str, Any]]
) -> dict[str, Any] | None:
    """Самый дешёвый товар из последнего ответа бота; не назван ни один — из всех обсуждённых."""
    recent = [c for c in context if c.get("recent") and priced(c)]
    said = next((m.content for m in reversed(messages) if isinstance(m, AIMessage)), "")
    named = set(mentioned_products(said, recent, limit=None)) if isinstance(said, str) else set()
    offered = [c for c in recent if c["id"] in named] or recent
    return min(offered, key=lambda c: c["price"], default=None)


def cheaper_note(shown: dict[str, Any], found: list[dict[str, Any]]) -> str:
    price = f"«{shown['name']}» за {money(shown['price'])}"
    if found and all(c.get("weak") for c in found):
        return (
            f"Покупатель просит дешевле, чем {price}. Предложи найденное дешевле, только если это"
            " такой же товар; иначе скажи, что дешевле такого нет. Скидку не обещай."
        )
    if found:
        return (
            f"Покупатель просит дешевле, чем {price}: предложи товары дешевле из найденных и"
            " назови их цены."
        )
    return (
        f"Покупатель просит дешевле, чем {price}, но подходящего дешевле в каталоге нет. Так и"
        " скажи; скидку не обещай, менеджера не предлагай."
    )


def missing_price_note(text: str, context: Iterable[dict[str, Any]]) -> str | None:
    """Модель о товаре без остатка говорит «нет» и опускает цену, даже когда о ней спросили."""
    if not ASKS_PRICE.search(text):
        return None
    top = next(
        (c for c in context if c.get("type") == "product" and not c.get("recent")),
        None,
    )
    if top is None or top.get("weak") or top.get("stock") != 0 or not top.get("price"):
        return None
    return (
        f"Покупатель спросил цену. «{top['name']}» стоит {money(top['price'])}: назови эту цену и"
        " скажи, что сейчас товара нет в наличии."
    )
