"""Чат на сайте магазина: оформление, приветствие и вопросы-подсказки."""

import uuid
from collections.abc import Sequence
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.billing.ledger import estimated_reply_price, get_balance
from app.booking.service import booking_enabled
from app.models import BotProfile, Product, Tenant
from app.niches import find_niche

DEFAULT_COLOR = "#006c82"
CATEGORY_LIMIT = 40
STARTERS = 4

GREETING = {
    "ru": "Здравствуйте! Спросите о товаре, доставке или оплате.",
    "kk": "Сәлеметсіз бе! Тауар, жеткізу немесе төлем туралы сұраңыз.",
}
QUESTIONS = {
    "booking": {"ru": "Когда можно записаться?", "kk": "Қашан жазылуға болады?"},
    "category": {"ru": "{} — что есть в наличии?", "kk": "{} — не бар?"},
    "delivery": {"ru": "Как работает доставка?", "kk": "Жеткізу қалай жүреді?"},
    "payment": {"ru": "Как можно оплатить?", "kk": "Қалай төлеуге болады?"},
}


class WidgetSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str | None = Field(default=None, max_length=80)
    greeting: str | None = Field(default=None, max_length=500)
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    side: Literal["left", "right"] | None = None
    starters: list[str] | None = Field(default=None, max_length=STARTERS)
    invite: str | None = Field(default=None, max_length=80)
    invite_delay: int | None = Field(default=None, ge=5, le=120)
    language: Literal["auto", "ru", "kk"] | None = None

    @field_validator("starters")
    @classmethod
    def clean_starters(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        cleaned = [item.strip() for item in value if item.strip()]
        if any(len(item) > 80 for item in cleaned):
            raise ValueError("вопрос длиннее 80 символов")
        return cleaned


class WidgetTexts(BaseModel):
    greeting: str
    starters: list[str]


class WidgetConfig(BaseModel):
    title: str
    color: str
    side: Literal["left", "right"]
    invite: str
    invite_delay: int
    language: Literal["auto", "ru", "kk"]
    online: bool
    service: bool
    texts: dict[Literal["ru", "kk"], WidgetTexts]


def suggest(keys: Sequence[tuple[str, str]], lang: str) -> list[str]:
    return [QUESTIONS[key][lang].format(value) for key, value in keys][:STARTERS]


async def _topics(db: AsyncSession, rules: dict[str, Any]) -> list[tuple[str, str]]:
    """Только то, на что бот точно ответит: свои категории, запись и заполненные правила."""
    topics: list[tuple[str, str]] = []
    if await booking_enabled(db):
        topics.append(("booking", ""))
    categories = await db.scalars(
        select(Product.category)
        .where(
            Product.is_active,
            Product.category.is_not(None),
            func.length(Product.category).between(2, CATEGORY_LIMIT),
        )
        .group_by(Product.category)
        .order_by(func.count().desc(), Product.category)
        .limit(2)
    )
    topics += [("category", str(name)) for name in categories]
    topics += [(key, "") for key in ("delivery", "payment") if rules.get(key)]
    return topics


async def widget_config(
    db: AsyncSession, tenant_id: uuid.UUID, stored: dict[str, Any], *, paused: bool
) -> WidgetConfig:
    settings = WidgetSettings.model_validate(stored)
    tenant = await db.get(Tenant, tenant_id)
    profile = (
        await db.execute(select(BotProfile.greeting, BotProfile.rules).where(BotProfile.is_active))
    ).one_or_none()
    balance = await get_balance(db)
    funded = balance > 0 and balance >= await estimated_reply_price(db)
    topics = (
        []
        if settings.starters is not None
        else await _topics(db, dict(profile.rules or {}) if profile else {})
    )
    greeting = settings.greeting or (profile.greeting if profile else None)

    niche = find_niche(tenant.niche) if tenant else None

    def texts(lang: Literal["ru", "kk"]) -> WidgetTexts:
        return WidgetTexts(
            greeting=greeting or GREETING[lang],
            starters=settings.starters if settings.starters is not None else suggest(topics, lang),
        )

    return WidgetConfig(
        title=settings.title or (tenant.name if tenant else ""),
        color=settings.color or DEFAULT_COLOR,
        side=settings.side or "right",
        invite=settings.invite or "",
        invite_delay=settings.invite_delay or 20,
        language=settings.language or "auto",
        online=bool(tenant and not tenant.bot_paused and not paused and funded),
        service=niche is not None and niche.service,
        texts={"ru": texts("ru"), "kk": texts("kk")},
    )
