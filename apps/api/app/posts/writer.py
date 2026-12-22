import re
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.prompt import money
from app.analytics.period import shop_timezone
from app.core.config import get_settings
from app.llm import LLM, Message
from app.marketing.copy import CampaignTextRejectedError, verify_campaign_text
from app.models import BotProfile, KbChunk, Post, Product, Tenant
from app.niches import find_niche
from app.posts.holidays import holidays_between

PostLang = Literal["ru", "kk"]
KINDS = ("new_arrival", "holiday", "product_of_week", "faq", "other")
PLAN_DAYS = 7
PLAN_PRODUCTS = 30
PLAN_KB = 8
POST_HOUR = 12
MAX_HASHTAGS = 5
HASHTAG_RE = re.compile(r"[^\w]+", re.UNICODE)


class PlanIdea(BaseModel):
    day: int = Field(description="Номер дня недели плана: 0 — первый день, 6 — последний")
    kind: str = Field(description="new_arrival, holiday, product_of_week, faq или other")
    topic: str = Field(description="Тема поста одной фразой, без цен и скидок")
    products: list[int] = Field(default_factory=list, description="Номера товаров из списка")


class PlanOut(BaseModel):
    ideas: list[PlanIdea]


class PostTextOut(BaseModel):
    text: str
    hashtags: list[str] = Field(default_factory=list)


@dataclass(frozen=True)
class WrittenPost:
    text: str
    hashtags: list[str]


def clean_hashtags(raw: list[str]) -> list[str]:
    tags: list[str] = []
    for item in raw:
        word = HASHTAG_RE.sub("", item.lstrip("#"))[:30]
        tag = f"#{word}"
        if word and tag.casefold() not in {t.casefold() for t in tags}:
            tags.append(tag)
        if len(tags) == MAX_HASHTAGS:
            break
    return tags


async def _shop_context(session: AsyncSession, tenant_id: uuid.UUID) -> tuple[Tenant, list[str]]:
    tenant = await session.get(Tenant, tenant_id)
    if tenant is None:
        raise LookupError("tenant_not_found")
    lines = [f"Магазин: {tenant.name}."]
    niche = find_niche(tenant.niche)
    if niche is not None:
        lines.append(f"Сфера: {niche.title}.")
    elif tenant.niche:
        lines.append(f"Сфера: {tenant.niche}.")
    if tenant.city:
        lines.append(f"Город: {tenant.city}.")
    tone = await session.scalar(
        select(BotProfile.tone).where(BotProfile.is_active.is_(True)).limit(1)
    )
    if tone:
        lines.append(f"Стиль общения магазина: {tone}.")
    return tenant, lines


async def plan_week(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    llm: LLM,
    *,
    start: date,
    count: int,
    lang: PostLang,
    created_by: uuid.UUID | None,
) -> list[Post]:
    tenant, lines = await _shop_context(session, tenant_id)
    products = list(
        await session.scalars(
            select(Product)
            .where(Product.is_active.is_(True), or_(Product.stock.is_(None), Product.stock > 0))
            .order_by(Product.created_at.desc())
            .limit(PLAN_PRODUCTS)
        )
    )
    chunks = list(await session.scalars(select(KbChunk).order_by(KbChunk.position).limit(PLAN_KB)))
    holidays = holidays_between(start, PLAN_DAYS)

    lines.append(f"План на {PLAN_DAYS} дней с {start.isoformat()}, нужно {count} постов.")
    if products:
        lines.append("Товары каталога (номер. название — цена):")
        for index, product in enumerate(products, start=1):
            price = money(product.price) if product.price is not None else "цена не указана"
            lines.append(f"{index}. {product.name} — {price}")
    else:
        lines.append("Товаров в каталоге нет: темы без конкретных товаров.")
    if chunks:
        lines.append("Частые вопросы и сведения из базы знаний:")
        lines.extend(f"- {(c.title or c.text)[:160]}" for c in chunks)
    if holidays:
        lines.append("Праздники в эти дни:")
        lines.extend(f"- день {(d - start).days}: {title}" for d, title in holidays)

    system = (
        "Ты составляешь контент-план постов для Instagram и Telegram-канала магазина. "
        "Темы опираются только на переданные товары, базу знаний и праздники: новинка или привоз, "
        "праздник, товар недели, ответ на частый вопрос. Распредели посты по разным дням. "
        "Не придумывай цены, скидки, акции и сроки. "
        f"Темы пиши на {'казахском' if lang == 'kk' else 'русском'} языке."
    )
    settings = get_settings()
    response = await llm.generate(
        model=settings.llm_model_reply,
        messages=[Message("system", system), Message("user", "\n".join(lines))],
        response_schema=PlanOut,
        thinking=settings.llm_thinking_reply or None,
    )
    plan = response.parsed if isinstance(response.parsed, PlanOut) else None
    if plan is None:
        plan = PlanOut.model_validate_json(response.text or "{}")

    zone = shop_timezone(tenant.timezone)
    posts: list[Post] = []
    for idea in plan.ideas[:count]:
        topic = " ".join(idea.topic.split())[:200]
        if not topic:
            continue
        refs = [products[i - 1] for i in dict.fromkeys(idea.products) if 1 <= i <= len(products)]
        day = start + timedelta(days=min(max(idea.day, 0), PLAN_DAYS - 1))
        image_url = next((p.images[0] for p in refs if p.images), None)
        posts.append(
            Post(
                tenant_id=tenant_id,
                topic=topic,
                kind=idea.kind if idea.kind in KINDS else "other",
                lang=lang,
                product_ids=[p.id for p in refs[:5]],
                platforms=["telegram"] if tenant.post_channel_chat_id else [],
                scheduled_at=datetime.combine(day, time(POST_HOUR), tzinfo=zone),
                image_source="product" if image_url else None,
                image_url=image_url,
                status="idea",
                created_by=created_by,
            )
        )
    session.add_all(posts)
    await session.flush()
    return posts


async def write_post(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    llm: LLM,
    *,
    post: Post,
    lang: PostLang,
    occasion: str,
) -> WrittenPost:
    _, lines = await _shop_context(session, tenant_id)
    products: list[Product] = []
    if post.product_ids:
        loaded = {
            p.id: p
            for p in await session.scalars(
                select(Product).where(Product.id.in_(post.product_ids), Product.is_active.is_(True))
            )
        }
        products = [loaded[pid] for pid in post.product_ids if pid in loaded]

    lines.append(f"Тема поста: {post.topic}.")
    if occasion:
        lines.append(f"Повод от владельца: {occasion}.")
    if products:
        lines.append("Товары из каталога (используй только эти названия и цены):")
        for product in products:
            price = money(product.price) if product.price is not None else "цена не указана"
            lines.append(f"- {product.name} — {price}")
    else:
        lines.append("Товары не выбраны: не указывай никаких цен.")

    system = (
        "Ты пишешь пост для Instagram и Telegram-канала магазина. 3–6 коротких предложений, "
        "живо и по делу, можно 1–2 эмодзи. В конце — простой призыв написать в магазин. "
        "Цены и названия бери строго из списка товаров. Не придумывай скидки, акции, проценты, "
        "промокоды и сроки, если их нет в поводе от владельца. Хэштеги верни отдельно: 2–5 штук. "
        f"Пиши на {'казахском' if lang == 'kk' else 'русском'} языке."
    )
    settings = get_settings()
    response = await llm.generate(
        model=settings.llm_model_reply,
        messages=[Message("system", system), Message("user", "\n".join(lines))],
        response_schema=PostTextOut,
        thinking=settings.llm_thinking_reply or None,
    )
    out = response.parsed if isinstance(response.parsed, PostTextOut) else None
    if out is None:
        out = PostTextOut.model_validate_json(response.text or "{}")
    text = out.text.strip()
    hashtags = clean_hashtags(out.hashtags)
    errors = verify_campaign_text(" ".join([text, *hashtags]), products, occasion)
    if errors:
        raise CampaignTextRejectedError(errors)
    return WrittenPost(text=text, hashtags=hashtags)
