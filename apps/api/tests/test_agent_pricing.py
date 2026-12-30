import uuid

import pytest
from langchain_core.messages import AIMessage, HumanMessage
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.pricing import CHEAPER, cheaper_note, cheapest_shown, missing_price_note
from app.agent.understand import Understanding
from app.llm.fake import FakeLLM
from tests.agent_helpers import make_agent, make_conversation
from tests.fake_ml import make_shop

CATALOG = [
    {"sku": "PN-001", "name": "Букет из 15 розовых пионов", "price": 32000, "stock": 6},
    {"sku": "RS-101", "name": "Букет из 25 красных роз", "price": 24000, "stock": 3},
    {"sku": "HR-009", "name": "Букет белых хризантем", "price": 8000, "stock": 7},
]


def item(key: str, price: int, **extra: object) -> dict[str, object]:
    return {"type": "product", "id": key, "name": f"Букет {key}", "price": price, **extra}


def understood(query: str) -> Understanding:
    return Understanding(lang="ru", intent="product", complexity="low", search_query=query)


@pytest.fixture
async def shop(owner_engine: AsyncEngine) -> tuple[uuid.UUID, uuid.UUID]:
    tenant_id = await make_shop(owner_engine, CATALOG)
    _, conversation_id = await make_conversation(owner_engine, tenant_id)
    return tenant_id, conversation_id


@pytest.mark.parametrize(
    ("said", "asks"),
    [
        ("а подешевле?", True),
        ("есть что-нибудь дешевле", True),
        ("Арзанырақ бар ма?", True),
        ("дешевле ничего нет? дороговато", True),
        ("а дешевле есть?", True),
        ("Қымбат екен", True),
        ("недорогой букет", False),
        ("а дешевле отдадите?", False),
        ("сколько стоит доставка", False),
    ],
)
def test_cheaper_words(said: str, asks: bool) -> None:
    assert bool(CHEAPER.search(said)) is asks


def test_cheapest_is_taken_from_last_reply() -> None:
    context = [
        item("ваза", 2000, recent=True),
        item("розы", 24000, recent=True),
        item("пионы", 32000, recent=True),
    ]
    said = [AIMessage("Есть «Букет розы» и «Букет пионы»."), HumanMessage("а подешевле?")]
    shown = cheapest_shown(said, context)
    assert shown is not None and shown["id"] == "розы"
    fallback = cheapest_shown([AIMessage("Подобрать ещё?")], context)
    assert fallback is not None and fallback["id"] == "ваза"
    assert cheapest_shown(said, [item("розы", 24000)]) is None


def test_weak_finds_are_not_pushed() -> None:
    note = cheaper_note(item("розы", 24000), [item("открытка", 500, weak=True)])
    assert "только если это такой же товар" in note


async def test_cheaper_shows_only_lower_prices(shop: tuple[uuid.UUID, uuid.UUID]) -> None:
    llm = FakeLLM(
        [
            understood("букет роз"),
            "Есть «Букет из 25 красных роз» за 24 000 ₸.",
            understood("букет"),
            "Дешевле — «Букет белых хризантем» за 8 000 ₸.",
        ]
    )
    agent, _ = await make_agent(llm)
    await agent.run(tenant_id=shop[0], conversation_id=shop[1], text="Есть розы?")
    result = await agent.run(tenant_id=shop[0], conversation_id=shop[1], text="а подешевле?")
    assert result.reply == "Дешевле — «Букет белых хризантем» за 8 000 ₸."
    block = llm.calls[3].messages[-1].text
    assert "просит дешевле, чем «Букет из 25 красных роз» за 24 000 ₸" in block
    found = block.split("о которых уже говорили")[0]
    assert "хризантем" in found and "пионов" not in found


async def test_nothing_cheaper_is_said_and_not_unanswered(
    shop: tuple[uuid.UUID, uuid.UUID], owner_engine: AsyncEngine
) -> None:
    llm = FakeLLM(
        [
            understood("хризантемы"),
            "Есть «Букет белых хризантем» за 8 000 ₸.",
            understood("букет"),
            "Дешевле 8 000 ₸ букетов нет.",
        ]
    )
    agent, _ = await make_agent(llm)
    await agent.run(tenant_id=shop[0], conversation_id=shop[1], text="Есть хризантемы?")
    await agent.run(tenant_id=shop[0], conversation_id=shop[1], text="а подешевле?")
    block = llm.calls[3].messages[-1].text
    assert "подходящего дешевле в каталоге нет" in block
    assert "ничего нового не нашлось" not in block
    assert "32 000" not in block
    async with owner_engine.connect() as conn:
        count = await conn.scalar(
            text("SELECT count(*) FROM unanswered WHERE tenant_id = :t"), {"t": shop[0]}
        )
    assert count == 0


@pytest.mark.parametrize("said", ["Сколько стоит?", "Почём розы", "Бағасы қанша?", "какая цена"])
def test_price_of_missing_product_is_named(said: str) -> None:
    note = missing_price_note(said, [item("розы", 24000, stock=0), item("пионы", 32000, stock=2)])
    assert note is not None and "24 000 ₸" in note


@pytest.mark.parametrize(
    ("said", "top"),
    [
        ("Есть розы?", {"stock": 0}),
        ("Сколько стоит?", {"stock": 3}),
        ("Сколько стоит?", {"stock": None}),
        ("Сколько стоит?", {"stock": 0, "weak": True}),
        ("Сколько стоит?", {"stock": 0, "recent": True}),
    ],
)
def test_no_price_note_without_need(said: str, top: dict[str, object]) -> None:
    assert missing_price_note(said, [item("розы", 24000, **top)]) is None
