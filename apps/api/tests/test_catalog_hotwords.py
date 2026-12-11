from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.catalog.hotwords import build_hotwords, catalog_hotwords
from app.db.session import tenant_session
from tests.fake_ml import make_shop


def test_frequent_words_come_first_and_ties_go_by_alphabet() -> None:
    names = ["Пионы розовые", "Пионы белые", "Гортензия белая", "Пионы пионы"]
    assert build_hotwords(names, 100) == "пионы, белая, белые, гортензия, розовые"


def test_numbers_units_short_and_service_words_are_dropped() -> None:
    names = [
        "Букет 25 роз для мамы, 60 см",
        "Чай 100 гр без сахара",
        "iPhone 15 Pro и чехол-книжка",
    ]
    words = build_hotwords(names, 200).split(", ")
    assert set(words) == {"букет", "роз", "мамы", "чай", "сахара", "iphone", "pro", "чехол-книжка"}


def test_kazakh_letters_survive() -> None:
    assert build_hotwords(["Қызғалдақ ақ", "Өрік және мейіз"], 100) == "мейіз, қызғалдақ, өрік"


def test_limit_cuts_on_a_whole_word() -> None:
    names = ["пион", "пион роза", "пион роза гортензия"]
    assert build_hotwords(names, 10) == "пион, роза"
    assert build_hotwords(names, 9) == "пион"
    assert build_hotwords(names, 3) == ""
    assert build_hotwords([], 100) == ""


async def test_catalog_hotwords_reads_active_products_of_the_shop(
    owner_engine: AsyncEngine,
) -> None:
    shop = await make_shop(
        owner_engine,
        [
            {"name": "Пионы розовые", "category": "Пионы", "price": 9000},
            {"name": "Пионы белые", "category": "Пионы", "price": 9500},
            {"name": "Кактус", "category": "Суккуленты", "price": 2000},
        ],
    )
    other = await make_shop(owner_engine, [{"name": "Шуруповёрт", "price": 30000}])
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE products SET is_active = false WHERE tenant_id = :t AND name = 'Кактус'"),
            {"t": shop},
        )
        await conn.execute(
            text(
                "UPDATE products SET synonyms = 'пионовидные' "
                "WHERE tenant_id = :t AND name = 'Пионы белые'"
            ),
            {"t": shop},
        )

    async with tenant_session(shop) as session:
        assert await catalog_hotwords(session, 100) == "пионы, белые, пионовидные, розовые"
        assert await catalog_hotwords(session, 0) == ""
    async with tenant_session(other) as session:
        assert await catalog_hotwords(session, 100) == "шуруповёрт"
