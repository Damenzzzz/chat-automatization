import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, ClassVar, Literal

from pydantic import BaseModel, Field, ValidationError, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import Context
from app.models import BookingSettings, ChainStep, Channel, Product, ShopEvent, User
from app.models import Chain as ChainRow

Mode = Literal["approve", "auto"]
CUSTOMER_CHANNELS = ("telegram", "whatsapp", "instagram")
TEXT_LIMIT = 700


class Missing(BaseModel):
    code: str
    text: str
    href: str


type Need = Callable[[AsyncSession], Awaitable[list[Missing]]]


class ModeSettings(BaseModel):
    mode: Mode = "approve"


def text_field(default: str) -> Any:
    return Field(default=default, min_length=10, max_length=TEXT_LIMIT)


class TextSettings(ModeSettings):
    @field_validator("*", mode="after")
    @classmethod
    def strip_texts(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value


@dataclass
class Plan:
    step: str
    due_at: datetime
    summary: str
    customer_id: uuid.UUID | None = None
    link_type: str | None = None
    link_id: uuid.UUID | None = None
    details: dict[str, Any] = field(default_factory=dict)


class Chain[S: BaseModel]:
    kind: ClassVar[str]
    title: ClassVar[str]
    when: ClassVar[str]
    then: ClassVar[tuple[str, ...]]
    events: ClassVar[frozenset[str]]
    steps: ClassVar[dict[str, str]] = {}
    default_enabled: ClassVar[bool] = False
    # Сообщение покупателю — реклама: отказ от рассылок его останавливает.
    marketing: ClassVar[bool] = True
    # Что должно быть включено; проверки общие, список цепочек делает каждую один раз.
    needs: ClassVar[tuple[Need, ...]] = ()
    settings_model: type[S]

    def step_title(self, step: str) -> str:
        return self.steps.get(step.split(":", 1)[0], self.title)

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return [gap for check in self.needs for gap in await check(session)]

    async def plan(self, ctx: Context, event: ShopEvent, settings: S) -> list[Plan] | None:
        """Шаги на событие; None — подождать, событие разберём на следующем проходе."""
        return []

    async def run(self, ctx: Context, step: ChainStep, settings: S) -> None:
        raise NotImplementedError

    async def sent(self, ctx: Context, step: ChainStep) -> None:
        """Сообщение шага ушло покупателю."""


def read_settings(chain: Chain[Any], row: ChainRow | None) -> BaseModel:
    model: type[BaseModel] = chain.settings_model
    try:
        return model.model_validate(row.settings if row else {})
    except ValidationError:
        return model()


def is_enabled(chain: Chain[Any], row: ChainRow | None) -> bool:
    return row.enabled if row else chain.default_enabled


async def chain_rows(session: AsyncSession) -> dict[str, ChainRow]:
    return {row.kind: row for row in await session.scalars(select(ChainRow))}


async def no_channel(session: AsyncSession) -> list[Missing]:
    found = await session.scalar(
        select(Channel.id)
        .where(
            Channel.type.in_(CUSTOMER_CHANNELS),
            Channel.status == "active",
            Channel.paused.is_(False),
        )
        .limit(1)
    )
    if found:
        return []
    return [
        Missing(
            code="no_channel",
            text="Подключите WhatsApp, Telegram или Instagram: на сайте написать первым нельзя",
            href="/channels",
        )
    ]


async def booking_off(session: AsyncSession) -> list[Missing]:
    if await session.scalar(select(BookingSettings.enabled)):
        return []
    return [Missing(code="booking_off", text="Включите онлайн-запись", href="/schedule")]


async def empty_catalog(session: AsyncSession) -> list[Missing]:
    if await session.scalar(select(Product.id).where(Product.is_active.is_(True)).limit(1)):
        return []
    return [Missing(code="catalog_empty", text="Добавьте товары в каталог", href="/products")]


async def no_owner_telegram(session: AsyncSession, roles: tuple[str, ...]) -> list[Missing]:
    channel = await session.scalar(
        select(Channel.id).where(Channel.type == "telegram", Channel.status == "active").limit(1)
    )
    chat = await session.scalar(
        select(User.id)
        .where(User.role.in_(roles), User.is_active, User.telegram_chat_id.is_not(None))
        .limit(1)
    )
    if channel and chat:
        return []
    return [
        Missing(
            code="no_owner_telegram",
            text="Подключите Telegram-бота и привяжите свой Telegram в настройках",
            href="/settings",
        )
    ]
