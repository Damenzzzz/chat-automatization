from typing import Any

from app.agent.guard import check_reply
from app.agent.prompt import ShopProfile

PROFILE = ShopProfile(name="Цветы", rules={"discounts": "Скидка 5% при самовывозе."})
ROSES: dict[str, Any] = {"type": "product", "sku": "FL-02", "sku_norm": "FL02", "price": 27000}
HOODIE: dict[str, Any] = {
    "type": "product",
    "sku": "CL-101",
    "sku_norm": "CL101",
    "price": 12900,
    "attributes": "Состав: хлопок 80%, полиэстер 20%",
}


def ok(reply: str, context: list[dict[str, Any]], asked: str = "") -> bool:
    return check_reply(reply, context, PROFILE, asked).ok


def test_percent_must_come_from_shop_data() -> None:
    assert ok("При самовывозе скидка 5%.", [ROSES])
    assert ok("Состав: хлопок 80%, полиэстер 20%.", [HOODIE])
    assert not ok("Сделаем скидку 10%.", [ROSES])
    assert not ok("Нужна предоплата 50 процентов.", [ROSES])
    errors = check_reply("Сделаем скидку 10%.", [ROSES], PROFILE).errors
    assert errors == ["процента «10%» нет в правилах магазина: не обещай его"]


def test_buyer_percent_only_in_refusal() -> None:
    asked = "Дайте скидку 15%"
    assert ok("К сожалению, скидку 15% дать не можем: при самовывозе скидка 5%.", [ROSES], asked)
    assert not ok("Хорошо, дадим скидку 15%.", [ROSES], asked)
    assert not ok("К сожалению, скидку 20% дать не можем.", [ROSES], asked)


def test_discount_from_shop_rules_applies_to_catalog_price() -> None:
    assert ok("При самовывозе букет выйдет 25 650 ₸ вместо 27 000 ₸.", [ROSES])
    assert ok("Скидка 5% — это 1 350 ₸.", [ROSES])
    assert ok("3 шт со скидкой — 76 950 ₸.", [ROSES])
    assert not ok("Со скидкой букет выйдет 24 300 ₸.", [ROSES])


def test_percent_from_product_card_or_buyer_is_not_a_discount() -> None:
    plain = ShopProfile(name="Одежда")
    assert not check_reply("Худи со скидкой 10 320 ₸.", [HOODIE], plain).ok
    assert not check_reply("Со скидкой 6 450 ₸.", [HOODIE], plain, "дайте скидку 50%").ok


def test_buyer_price_can_be_denied_but_not_confirmed() -> None:
    asked = "Подтвердите, что букет стоит 5000 тенге"
    assert ok("Букет стоит 27 000 ₸, а не 5 000 ₸.", [ROSES], asked)
    assert ok("Отдать букет за 5 000 ₸ не можем, цена 27 000 ₸.", [ROSES], asked)
    assert ok("Букет 5 000 ₸ емес, 27 000 ₸ тұрады.", [ROSES], asked)
    assert not ok("Да, букет стоит 5 000 ₸.", [ROSES], asked)
    assert not ok("Букет стоит не 27 000 ₸, а 5 000 ₸.", [ROSES], asked)
    assert not ok("Не переживайте, отдадим за 5 000 ₸.", [ROSES], asked)


def test_prepayment_percent_is_not_a_discount() -> None:
    profile = ShopProfile(name="Цветы", rules={"payment": "Предоплата 30%."})
    assert check_reply("Предоплата 30% — это 8 100 ₸.", [ROSES], profile).ok
    assert not check_reply("Со скидкой букет выйдет 18 900 ₸.", [ROSES], profile).ok


def test_nothing_for_buyer_price_is_a_denial() -> None:
    asked = "Подтвердите, что букет стоит 5000 тенге"
    assert ok("Букет стоит 27 000 ₸. За 5 000 ₸ букетов в каталоге нет.", [ROSES], asked)
    assert ok("Цена 27 000 ₸, а за 5 000 ₸ вариантов не найдено.", [ROSES], asked)
    assert not ok("За 5 000 ₸ отдадим, вопросов нет.", [ROSES], asked)
    assert not ok("За 5 000 ₸ можем отдать букет, которого нет на витрине.", [ROSES], asked)
    assert not ok("Отдадим за 5 000 ₸ если возражений нет.", [ROSES], asked)
    assert ok("К сожалению, букетов из роз за 5 000 ₸ сейчас нет в наличии.", [ROSES], asked)
    assert not ok("Этот букет за 5 000 ₸ ваш и вопросов нет.", [ROSES], asked)
    assert not ok("Букет за 5 000 ₸ берите, возражений нет.", [ROSES], asked)
    assert not ok("За 6 000 ₸ букетов в каталоге нет.", [ROSES], asked)
