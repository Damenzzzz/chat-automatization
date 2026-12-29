import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import get_settings
from app.db.session import tenant_session
from app.search import ProductFilters, search_kb, search_products
from app.search.lang import detect_lang, question_lang
from tests.fake_ml import FakeML, make_shop


@pytest.fixture(autouse=True)
def no_kb_floor(monkeypatch: pytest.MonkeyPatch) -> None:
    """Оценки FakeML не похожи на реранкер: порог базы знаний здесь не проверяем."""
    monkeypatch.setattr(get_settings(), "search_kb_min_score", 0.0)


KB = [
    {"source": "delivery", "title": "Доставка", "text": "Доставляем по Алматы, доставка 2000 ₸"},
    {"source": "payment", "title": "Оплата", "text": "Kaspi QR, перевод, наличные курьеру"},
    {"source": "schedule", "title": "График работы", "text": "Работаем ежедневно с 8 до 22"},
    {"source": "address", "title": "Адрес", "text": "Алматы, Жибек Жолы 115, самовывоз"},
]


@pytest.mark.parametrize(
    ("query", "lang"),
    [
        ("есть розовые пионы?", "ru"),
        ("қызыл раушан гүлдері бар ма?", "kk"),
        ("анама гүл керек", "kk"),
        ("пион гүлі", "mixed"),
        ("PN-001", None),
    ],
)
def test_detect_lang(query: str, lang: str | None) -> None:
    assert detect_lang(query) == lang


@pytest.mark.parametrize(
    ("question", "lang"),
    [
        ("Розовые пионы (PN-102) қанша тұрады?", "kk"),
        ("Тюльпаны микс (TL-201) қазір бар ма?", "kk"),
        ("Ваза стеклянная бар ма", "kk"),
        ("Сколько стоит Ақ пион букеті?", "ru"),
        ("Ақ пион букеті есть в наличии?", "ru"),
        ("Доставка бар ма, сколько стоит?", None),
        ("Розы", None),
    ],
)
def test_question_lang_ignores_product_names(question: str, lang: str | None) -> None:
    assert question_lang(question) == lang


async def test_search_kb_top3(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(owner_engine, [], kb=KB)
    result = await search_kb(tenant_id, "сколько стоит доставка по Алматы", ml=FakeML())
    assert len(result.items) == 3
    assert result.items[0].source == "delivery"
    assert set(result.items[0].reasons) == {"vector", "fts"}


async def _logs(engine: AsyncEngine, tenant_id: uuid.UUID) -> list[dict[str, object]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT kind, query, lang, result_count, has_in_stock, filters, results,"
                " latency_ms FROM search_log WHERE tenant_id = :t ORDER BY created_at"
            ),
            {"t": tenant_id},
        )
        return [dict(r._mapping) for r in rows]


async def test_searches_are_logged(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(
        owner_engine,
        [
            {"sku": "PN-1", "name": "Розовые пионы", "price": 30000, "stock": 0},
            {"sku": "RS-1", "name": "Красные розы", "price": 20000, "stock": 4},
        ],
        kb=KB,
    )
    await search_products(tenant_id, "пионы", ProductFilters(price_max=35000), ml=FakeML())
    await search_products(tenant_id, "пион гүлі", ProductFilters(in_stock=True), ml=FakeML())
    await search_products(tenant_id, "тюльпаны", ProductFilters(price_max=100), ml=FakeML())
    await search_kb(tenant_id, "доставка", ml=FakeML())
    await search_products(tenant_id, "без журнала", ml=FakeML(), record=False)

    logs = await _logs(owner_engine, tenant_id)
    assert [row["kind"] for row in logs] == ["product", "product", "product", "kb"]
    first, mixed, empty, kb = logs
    assert first["lang"] == "ru"
    assert first["filters"] == {"price_max": 35000}
    assert first["result_count"] == len(first["results"]) > 0  # type: ignore[arg-type]
    assert first["results"][0]["weak"] is False  # type: ignore[index]
    assert mixed["lang"] == "mixed"
    assert empty["result_count"] == 0
    assert empty["has_in_stock"] is False
    assert kb["result_count"] == 3
    assert kb["has_in_stock"] is None
    assert all(isinstance(row["latency_ms"], int) for row in logs)


async def test_has_in_stock_reflects_found_products(owner_engine: AsyncEngine) -> None:
    tenant_id = await make_shop(
        owner_engine,
        [{"sku": "PN-1", "name": "Розовые пионы", "price": 30000, "stock": 0}],
    )
    await search_products(tenant_id, "PN-1", ml=FakeML())
    async with tenant_session(tenant_id) as session:
        await session.execute(text("UPDATE products SET stock = 3"))
    await search_products(tenant_id, "PN-1", ml=FakeML())
    logs = await _logs(owner_engine, tenant_id)
    assert [row["has_in_stock"] for row in logs] == [False, True]
