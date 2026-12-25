from typing import ClassVar

from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.chains.base import Chain, Missing, TextSettings, no_channel, text_field

DEFAULT_TEXT = (
    "Здравствуйте! Спасибо за покупку. Всё ли понравилось?"
    " Будем рады короткому отзыву — он нам очень помогает."
)


class AfterPurchaseSettings(TextSettings):
    tag: bool = True
    review_days: int = Field(default=3, ge=0, le=60)
    review_text: str = text_field(DEFAULT_TEXT)


class AfterPurchase(Chain[AfterPurchaseSettings]):
    kind = "after_purchase"
    title = "После покупки"
    when = "Заявка выполнена"
    then = (
        "Покупателю ставится метка по категории товара, например «покупал: Букеты»",
        "Через несколько дней бот просит отзыв",
    )
    events = frozenset({"lead.done"})
    steps: ClassVar[dict[str, str]] = {"tag": "Метка покупателю", "review": "Просьба об отзыве"}
    settings_model = AfterPurchaseSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await no_channel(session)
