import uuid
from datetime import date

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import tenant_session
from app.llm.fake import FakeLLM
from app.marketing.copy import CampaignTextRejectedError
from app.models import Post
from app.posts.holidays import holidays_between
from app.posts.writer import PlanIdea, PlanOut, PostTextOut, clean_hashtags, plan_week, write_post
from tests.conftest import create_user


def test_constitution_day_moved_to_march() -> None:
    assert holidays_between(date(2027, 3, 15), 1) == [(date(2027, 3, 15), "День Конституции")]
    assert holidays_between(date(2027, 8, 30), 1) == []


def test_holidays_between_covers_nauryz_and_new_year() -> None:
    nauryz = holidays_between(date(2027, 3, 20), 7)
    assert [title for _, title in nauryz] == ["Наурыз мейрамы"] * 3
    winter = holidays_between(date(2026, 12, 29), 7)
    assert [(d.isoformat(), t) for d, t in winter] == [
        ("2026-12-31", "Канун Нового года"),
        ("2027-01-01", "Новый год"),
    ]


def test_clean_hashtags_keeps_few_unique_words() -> None:
    raw = ["цветы", "#Цветы", "#букет на заказ", "##алматы", "#", "a", "b", "c", "d"]
    assert clean_hashtags(raw) == ["#цветы", "#букетназаказ", "#алматы", "#a", "#b"]


async def _product(engine: AsyncEngine, tenant_id: uuid.UUID, name: str, price: int) -> uuid.UUID:
    async with engine.begin() as conn:
        pid = await conn.scalar(
            text(
                "INSERT INTO products (tenant_id, name, price, images)"
                " VALUES (:t, :n, :p, ARRAY['https://cdn.example.kz/p.jpg']) RETURNING id"
            ),
            {"t": tenant_id, "n": name, "p": price},
        )
    assert isinstance(pid, uuid.UUID)
    return pid


async def test_plan_week_maps_products_and_clamps_days(owner_engine: AsyncEngine) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    peony = await _product(owner_engine, tenant_id, "Букет пионов", 32000)
    llm = FakeLLM(
        [
            PlanOut(
                ideas=[
                    PlanIdea(day=0, kind="new_arrival", topic="Привоз пионов", products=[1, 1, 9]),
                    PlanIdea(day=12, kind="weird", topic="  Как ухаживать  за букетом "),
                    PlanIdea(day=2, kind="faq", topic="   "),
                ]
            )
        ]
    )
    async with tenant_session(tenant_id) as session:
        posts = await plan_week(
            session,
            tenant_id,
            llm,
            start=date(2027, 3, 20),
            count=5,
            lang="ru",
            created_by=None,
        )
        first, second = posts
        assert len(posts) == 2
        assert (first.topic, first.kind, first.product_ids) == (
            "Привоз пионов",
            "new_arrival",
            [peony],
        )
        assert first.image_source == "product"
        assert first.status == "idea"
        assert second.kind == "other"
        assert second.topic == "Как ухаживать за букетом"
        assert second.scheduled_at is not None
        assert second.scheduled_at.date() == date(2027, 3, 26)

    prompt = llm.calls[0].messages[1].text
    assert "1. Букет пионов — 32 000 ₸" in prompt
    assert "Наурыз мейрамы" in prompt
    assert llm.calls[0].response_schema is PlanOut


async def test_write_post_rejects_invented_price_and_discount(owner_engine: AsyncEngine) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    peony = await _product(owner_engine, tenant_id, "Букет пионов", 32000)
    llm = FakeLLM(
        [
            PostTextOut(
                text="Букет пионов за 32 000 ₸ уже ждёт вас!", hashtags=["пионы", "#цветы"]
            ),
            PostTextOut(text="Букет пионов всего за 19 000 ₸!", hashtags=[]),
            PostTextOut(text="Свежие пионы!", hashtags=["#скидки"]),
        ]
    )
    async with tenant_session(tenant_id) as session:
        post = Post(tenant_id=tenant_id, topic="Привоз", product_ids=[peony])
        session.add(post)
        await session.flush()
        written = await write_post(session, tenant_id, llm, post=post, lang="ru", occasion="")
        assert written.hashtags == ["#пионы", "#цветы"]
        assert "32 000 ₸" in written.text
        with pytest.raises(CampaignTextRejectedError, match="unknown_price"):
            await write_post(session, tenant_id, llm, post=post, lang="ru", occasion="")
        with pytest.raises(CampaignTextRejectedError, match="invented_discount"):
            await write_post(session, tenant_id, llm, post=post, lang="ru", occasion="")
