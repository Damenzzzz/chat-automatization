import uuid
from datetime import UTC, datetime

import pytest

from app.channels.outgoing import (
    button_text,
    clip,
    mentioned_products,
    order_button,
    product_card,
    split_text,
)
from app.channels.types import IncomingMessage, Media


def test_incoming_message_survives_json_roundtrip() -> None:
    message = IncomingMessage(
        channel_id=uuid.uuid4(),
        external_id="1",
        customer_external_id="77",
        text="привет",
        media=[Media(file_id="abc", mime_type="audio/ogg")],
        received_at=datetime(2026, 11, 5, tzinfo=UTC),
    )
    assert IncomingMessage.model_validate_json(message.model_dump_json()) == message


def test_order_button_roundtrip_keeps_language() -> None:
    button = order_button("PN-004", "kk")
    assert button is not None
    assert button.title == "Тапсырыс беру"
    assert button_text(button.payload) == "PN-004 тапсырыс бергім келеді"
    ru = order_button("PN-004", "mixed")
    assert ru is not None and button_text(ru.payload) == "Хочу заказать PN-004"


def test_order_button_skips_payload_over_platform_limit() -> None:
    assert order_button("S" * 60, "ru") is None
    assert order_button(None, "ru") is None


def test_button_text_ignores_unknown_payload() -> None:
    assert button_text("delete:everything") is None


def test_only_mentioned_products_become_cards() -> None:
    context = [
        {"type": "product", "id": "1", "name": "Белые пионы", "sku": "PN-1"},
        {"type": "product", "id": "2", "name": "Красные розы", "sku": "RS-2"},
        {"type": "product", "id": "3", "name": "Тюльпаны", "sku": "TL-3"},
        {"type": "kb", "id": "4", "title": "Белые пионы"},
    ]
    reply = "Советую белые пионы, а артикул TL-3 тоже хорош."
    assert mentioned_products(reply, context) == ["1", "3"]


PEONY_CATALOG = [
    {"type": "product", "id": "1", "name": "Пионы розовые 15 шт", "sku": "PN-1", "price": 32000},
    {"type": "product", "id": "2", "name": "Пионы белые 25 шт", "sku": "PN-2", "price": 52000},
    {"type": "product", "id": "3", "name": "Пионы коралловые 11 шт", "sku": "PN-3", "price": 27000},
    {
        "type": "product",
        "id": "4",
        "name": "Пионы в шляпной коробке",
        "sku": "PN-4",
        "price": 45000,
    },
    {"type": "product", "id": "5", "name": "Букет из 7 пионов микс", "sku": "PN-5", "price": 16500},
]


@pytest.mark.parametrize(
    ("reply", "products", "expected"),
    [
        pytest.param(
            "Можем предложить розовые пионы с доставкой.",
            [PEONY_CATALOG[0]],
            ["1"],
            id="word-order",
        ),
        pytest.param(
            "Букет из розовых пионов отлично подойдёт.",
            [PEONY_CATALOG[0]],
            ["1"],
            id="cases-ru",
        ),
        pytest.param(
            "Нежный букет из ромашки в наличии.",
            [{"type": "product", "id": "1", "name": "Букет из ромашек 15 шт", "sku": "CH-1"}],
            ["1"],
            id="cases-ru-fleeting-vowel",
        ),
        pytest.param(
            "Ақ қызғалдақтар шоғынан бар.",
            [{"type": "product", "id": "1", "name": "Ақ қызғалдақ шоғы", "sku": "TL-1"}],
            ["1"],
            id="kazakh-possessive-case",
        ),
        pytest.param(
            "Сізге қызыл раушан гүлдерін ұсынамыз.",
            [{"type": "product", "id": "1", "name": "Қызыл раушан гүлі", "sku": "RS-1"}],
            ["1"],
            id="kazakh-plural-accusative",
        ),
        pytest.param(
            "Обратите внимание на PN-1.",
            [PEONY_CATALOG[0]],
            ["1"],
            id="sku-exact",
        ),
        pytest.param(
            "Артикул RS-101 в наличии.",
            [
                {"type": "product", "id": "1", "name": "Роза кустовая", "sku": "RS-1"},
                {"type": "product", "id": "2", "name": "Букет из 101 розы", "sku": "RS-101"},
            ],
            ["2"],
            id="sku-boundary",
        ),
        pytest.param(
            "Розовые пионы отдадим за 32 000 ₸.",
            [{"type": "product", "id": "1", "name": "Букет из 15 розовых пионов", "price": 32000}],
            ["1"],
            id="price-with-word",
        ),
        pytest.param(
            "Пионы в наличии. Бюджет 32 000 ₸ подходит.",
            [{"type": "product", "id": "1", "name": "Букет из 15 розовых пионов", "price": 32000}],
            [],
            id="price-other-sentence",
        ),
        pytest.param(
            "У нас есть разные пионы, подскажу по цвету и бюджету.",
            PEONY_CATALOG,
            [],
            id="generic-query-no-cards",
        ),
        pytest.param(
            "Советую белые пионы.",
            PEONY_CATALOG[:2],
            ["2"],
            id="two-similar-picked-by-color",
        ),
        pytest.param(
            "Есть букет из 51 тюльпана.",
            [
                {"type": "product", "id": "1", "name": "Букет из 25 тюльпанов", "price": 12500},
                {"type": "product", "id": "2", "name": "Букет из 51 тюльпана", "price": 23000},
            ],
            ["2"],
            id="two-similar-picked-by-number",
        ),
        pytest.param(
            "Рекомендую букет из белых роз.",
            [
                {"type": "product", "id": "1", "name": "Букет из роз"},
                {"type": "product", "id": "2", "name": "Букет из белых роз"},
            ],
            ["2"],
            id="two-similar-nested-name",
        ),
        pytest.param(
            "Сначала посмотрите PN-4, потом белые пионы, коралловые пионы и розовые пионы.",
            PEONY_CATALOG[:4],
            ["4", "2", "3"],
            id="mention-order-and-limit",
        ),
    ],
)
def test_mentioned_products_matching_table(
    reply: str, products: list[dict[str, object]], expected: list[str]
) -> None:
    assert mentioned_products(reply, products) == expected


def test_card_caption_has_db_price_and_https_image_only() -> None:
    card = product_card(
        name="Белые пионы",
        sku="PN-1",
        price=52000,
        images=["http://shop.kz/a.jpg", "https://shop.kz/b.jpg"],
        lang="ru",
    )
    assert card.caption == "Белые пионы\n52 000 ₸"
    assert card.image_url == "https://shop.kz/b.jpg"
    assert product_card(name="X", sku=None, price=None, images=[], lang="ru").caption == "X"


def test_split_text_respects_limit_and_keeps_words() -> None:
    text = "слово " * 100
    chunks = split_text(text, 50)
    assert all(len(c) <= 50 for c in chunks)
    assert " ".join(chunks).split() == text.split()
    assert split_text("a" * 120, 50) == ["a" * 50, "a" * 50, "a" * 20]
    assert split_text("   ", 50) == []


def test_clip_marks_truncation() -> None:
    assert clip("короткий", 20) == "короткий"
    assert clip("x" * 30, 10) == "x" * 9 + "…"
