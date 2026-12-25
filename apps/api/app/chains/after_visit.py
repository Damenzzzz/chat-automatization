from typing import ClassVar

from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.chains.base import Chain, Missing, TextSettings, booking_off, no_channel, text_field

THANKS_TEXT = (
    "Здравствуйте! Спасибо, что пришли к нам. Как вам результат? Будем рады короткому отзыву."
)
REPEAT_TEXT = "Здравствуйте! Прошло уже несколько недель после визита. Записать вас снова?"


class AfterVisitSettings(TextSettings):
    thanks_hours: int = Field(default=3, ge=0, le=72)
    repeat_weeks: int = Field(default=4, ge=0, le=52)
    thanks_text: str = text_field(THANKS_TEXT)
    repeat_text: str = text_field(REPEAT_TEXT)


class AfterVisit(Chain[AfterVisitSettings]):
    kind = "after_visit"
    title = "После визита"
    when = "Клиент пришёл на запись"
    then = (
        "Через несколько часов — благодарность и просьба об отзыве",
        "Через несколько недель — предложение записаться снова",
    )
    events = frozenset({"visit.done"})
    steps: ClassVar[dict[str, str]] = {"thanks": "Благодарность", "repeat": "Пора повторить"}
    settings_model = AfterVisitSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await booking_off(session) + await no_channel(session)
