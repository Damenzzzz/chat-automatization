import uuid
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.guard import check_reply, quantities
from app.agent.prompt import ShopProfile
from app.agent.understand import Understanding
from app.llm.fake import FakeLLM
from tests.agent_helpers import make_agent, make_conversation, nodes
from tests.fake_ml import make_shop

PROFILE = ShopProfile(name="Стройка", rules={"delivery": "Доставка 5 000 ₸ за рейс"})
CEMENT: dict[str, Any] = {"type": "product", "sku": "CM-500", "sku_norm": "CM500", "price": 2900}
KAZY: dict[str, Any] = {"type": "product", "sku": "KZ-01", "sku_norm": "KZ01", "price": 9500}
CASE: dict[str, Any] = {"type": "product", "sku": "CS-15", "sku_norm": "CS15", "price": 4990}


def ok(reply: str, context: list[dict[str, Any]], asked: str = "", **extra: Any) -> bool:
    return check_reply(reply, context, PROFILE, asked, **extra).ok


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("20 мешков цемента", {20.0}),
        ("3 шт и 2 пары", {3.0, 2.0}),
        ("1,5 кг казы", {1.5}),
        ("300 г казы", {0.3}),
        ("взвесьте полкило", {0.5}),
        ("привезём за 3 дня в 15:00", set()),
        ("256 ГБ, 6.6 дюйма, 33 класс, 42 размер", set()),
        ("12 900 ₸ и 5 тыс. тг", set()),
    ],
)
def test_quantities(text: str, expected: set[float]) -> None:
    assert quantities(text) == expected


def test_any_unit_counts_as_quantity() -> None:
    assert ok("20 мешков выйдут в 58 000 ₸.", [CEMENT])
    assert ok("На 30 м² нужно 10 листов, это 29 000 ₸.", [CEMENT])
    assert not ok("20 мешков выйдут в 60 000 ₸.", [CEMENT])


def test_line_total_adds_up_with_delivery() -> None:
    assert ok("20 мешков — 58 000 ₸, доставка 5 000 ₸, итого 63 000 ₸.", [CEMENT])
    assert not ok("20 мешков — 58 000 ₸, с доставкой 64 000 ₸.", [CEMENT])


def test_quantity_from_earlier_message_of_the_buyer() -> None:
    earlier = ["Почём цемент? Нужно 20 мешков"]
    assert ok("С доставкой выйдет 63 000 ₸.", [CEMENT], "А с доставкой?", earlier=earlier)
    assert not ok("С доставкой выйдет 63 000 ₸.", [CEMENT], "А с доставкой?")
    assert not ok("Цемент стоит 500 ₸.", [CEMENT], "А сколько?", earlier=["отдайте за 500"])


def test_time_and_specs_are_not_quantity() -> None:
    assert not ok("Привезём за 4 дня, итого 11 600 ₸.", [CEMENT])
    assert not ok("Чехол на версию 256 ГБ стоит 1 277 440 ₸.", [CASE])


def test_weight_goods_are_priced_by_fraction() -> None:
    assert ok("1,5 кг казы — 14 250 ₸.", [KAZY])
    assert ok("300 г казы — 2 850 ₸.", [KAZY])
    assert ok("Полкило казы будет стоить 4 750 ₸.", [KAZY])
    assert not ok("Казы стоит 4 750 ₸ за килограмм.", [KAZY])


def test_long_price_list_does_not_push_out_product_price() -> None:
    tariffs = ", ".join(f"район {n} — {1000 + n * 50} ₸" for n in range(1, 46))
    context: list[dict[str, Any]] = [
        {"type": "product", "sku": "TV-1", "sku_norm": "TV1", "price": 500000},
        {"type": "kb", "source": "delivery", "text": f"Доставка: {tariffs}."},
    ]
    assert ok("Телевизор стоит 500 000 ₸.", context)
    assert ok("Телевизор 500 000 ₸, доставка 1 050 ₸, итого 501 050 ₸.", context)


async def test_total_in_next_turn_uses_quantity_from_dialog(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(
        owner_engine, [{"sku": "CM-500", "name": "Цемент в мешках", "price": 2900, "stock": 400}]
    )
    _, conversation_id = await make_conversation(owner_engine, tenant_id)
    asked = Understanding(lang="ru", intent="product", complexity="low", search_query="цемент")
    again = asked.model_copy(update={"follow_up": True})
    llm = FakeLLM([asked, "Цемент 2 900 ₸, 20 мешков — 58 000 ₸.", again, "Всего 58 000 ₸."])
    agent, _ = await make_agent(llm)
    run: dict[str, Any] = {"tenant_id": tenant_id, "conversation_id": conversation_id}
    await agent.run(**run, text="Почём цемент? Нужно 20 мешков", external_id=uuid.uuid4().hex)
    result = await agent.run(**run, text="Так сколько всего?", external_id=uuid.uuid4().hex)

    assert result.reply == "Всего 58 000 ₸."
    assert "fallback" not in nodes(result.trace)
    assert nodes(result.trace).count("guard_out") == 1
