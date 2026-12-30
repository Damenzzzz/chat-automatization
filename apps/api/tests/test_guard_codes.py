from typing import Any

from app.agent.guard import check_reply
from app.agent.prompt import ShopProfile

PROFILE = ShopProfile(name="Техника")
PHONE: dict[str, Any] = {
    "type": "product",
    "sku": "SM-A556",
    "sku_norm": "SMA556",
    "name": "Samsung Galaxy A55 8/256 ГБ",
    "price": 199990,
    "stock": 5,
    "description": "Смартфон с защитой от воды IP67.",
}
CEMENT: dict[str, Any] = {
    "type": "product",
    "sku": "CM-500",
    "sku_norm": "CM500",
    "name": "Цемент М500 50 кг",
    "price": 2900,
    "stock": 400,
}


def errors(reply: str, context: list[dict[str, Any]], asked: str = "") -> list[str]:
    return check_reply(reply, context, PROFILE, asked).errors


def test_model_names_from_catalog_are_not_foreign_articles() -> None:
    assert not errors("Galaxy A55 стоит 199 990 ₸, защита от воды IP67.", [PHONE])
    assert not errors("Цемент М500 — 2 900 ₸ за мешок.", [CEMENT])
    assert not errors("Артикул SM-A556, в наличии 5 шт.", [PHONE])


def test_code_from_knowledge_base_passes() -> None:
    kb = {"type": "kb", "source": "tariff", "text": "Тариф доставки K25 — по городу."}
    assert not errors("Доставим по тарифу K25.", [kb])


def test_unknown_article_is_still_rejected() -> None:
    assert "S23" in " ".join(errors("Есть Galaxy S23 за 199 990 ₸", [PHONE]))
    assert "RS-101" in " ".join(errors("Возьмите RS-101", [PHONE, CEMENT]))


def test_buyer_model_can_be_named_only_when_it_is_absent() -> None:
    asked = "Samsung Galaxy S24 есть?"
    assert not errors("К сожалению, Galaxy S24 у нас нет. Есть Galaxy A55.", [PHONE], asked)
    assert not errors("Galaxy S24 нет в наличии, могу предложить A55.", [PHONE], asked)
    assert errors("Да, Galaxy S24 есть в наличии.", [PHONE], asked)
    assert errors("Galaxy S24 привезём завтра.", [PHONE], asked)
    assert errors("К сожалению, Galaxy S23 у нас нет.", [PHONE], asked)


def test_lead_number_is_not_an_article() -> None:
    lead = {"type": "lead", "id": "x", "number": "b7667a01", "total_kzt": 199990}
    assert not errors("Заявка b7667a01 оформлена на 199 990 ₸.", [PHONE, lead])
    assert errors("Заявка c1234d02 оформлена на 199 990 ₸.", [PHONE, lead])
