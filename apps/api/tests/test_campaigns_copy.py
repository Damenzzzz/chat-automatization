import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import tenant_session
from app.llm.fake import FakeLLM
from app.marketing.copy import (
    CampaignTextRejectedError,
    suggest_campaign_text,
    verify_campaign_text,
)
from tests.conftest import create_user


async def _add_product(
    engine: AsyncEngine, tenant_id: uuid.UUID, name: str, price: int | None
) -> uuid.UUID:
    async with engine.begin() as conn:
        pid = await conn.scalar(
            text("INSERT INTO products (tenant_id, name, price) VALUES (:t, :n, :p) RETURNING id"),
            {"t": tenant_id, "n": name, "p": price},
        )
    assert isinstance(pid, uuid.UUID)
    return pid


async def test_suggest_text_uses_db_products_and_accepts_exact_prices(
    owner_engine: AsyncEngine,
) -> None:
    tenant_id, _, _ = await create_user(owner_engine, tenant_name="Цветы Пион")
    p1 = await _add_product(owner_engine, tenant_id, "Букет пионов", 32000)
    p2 = await _add_product(owner_engine, tenant_id, "Открытка ручной работы", 1500)

    llm = FakeLLM(
        [
            "Здравствуйте, {имя}! К нам приехали свежие «Букет пионов» за 32 000 ₸"
            " и «Открытка ручной работы» за 1 500 ₸. Напишите, если хотите заказать."
        ]
    )
    async with tenant_session(tenant_id) as session:
        result = await suggest_campaign_text(
            session,
            tenant_id,
            llm,
            occasion="Новое поступление к весне",
            product_ids=[p1, p2],
            lang="ru",
        )

    assert "32 000 ₸" in result
    assert "1 500 ₸" in result
    prompt = llm.calls[0].messages[-1].text
    assert "Букет пионов" in prompt
    assert "32 000 ₸" in prompt


async def test_suggest_text_rejects_hallucinated_price(owner_engine: AsyncEngine) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    p1 = await _add_product(owner_engine, tenant_id, "Букет пионов", 32000)

    llm = FakeLLM(["Здравствуйте, {имя}! Букет пионов сейчас стоит 25 000 ₸!"])
    async with tenant_session(tenant_id) as session:
        with pytest.raises(CampaignTextRejectedError) as exc:
            await suggest_campaign_text(
                session,
                tenant_id,
                llm,
                occasion="Новое поступление",
                product_ids=[p1],
                lang="ru",
            )
    assert "unknown_price:25000" in exc.value.reasons


async def test_suggest_text_rejects_price_when_no_products_selected(
    owner_engine: AsyncEngine,
) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    llm = FakeLLM(["Здравствуйте! Новая коллекция от 10 000 ₸."])
    async with tenant_session(tenant_id) as session:
        with pytest.raises(CampaignTextRejectedError) as exc:
            await suggest_campaign_text(
                session,
                tenant_id,
                llm,
                occasion="Новая коллекция",
                product_ids=[],
                lang="ru",
            )
    assert "unknown_price:10000" in exc.value.reasons


async def test_suggest_text_rejects_invented_discount_and_deadline(
    owner_engine: AsyncEngine,
) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    p1 = await _add_product(owner_engine, tenant_id, "Букет пионов", 32000)

    llm_discount = FakeLLM(["Здравствуйте, {имя}! Скидка 15% на Букет пионов — 32 000 ₸."])
    async with tenant_session(tenant_id) as session:
        with pytest.raises(CampaignTextRejectedError) as exc:
            await suggest_campaign_text(
                session, tenant_id, llm_discount, occasion="Привоз цветов", product_ids=[p1]
            )
    assert "invented_discount" in exc.value.reasons

    llm_deadline = FakeLLM(["Здравствуйте, {имя}! Только сегодня Букет пионов за 32 000 ₸."])
    async with tenant_session(tenant_id) as session:
        with pytest.raises(CampaignTextRejectedError) as exc:
            await suggest_campaign_text(
                session, tenant_id, llm_deadline, occasion="Привоз цветов", product_ids=[p1]
            )
    assert "invented_deadline" in exc.value.reasons


def test_percent_must_come_from_the_occasion() -> None:
    assert verify_campaign_text("Скидка 10% на всё", [], "Скидка 10 % к празднику") == []
    assert verify_campaign_text("Скидка 30% на всё", [], "Скидка 10% к празднику") == [
        "invented_percent"
    ]
