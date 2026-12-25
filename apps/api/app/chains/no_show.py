from typing import ClassVar

from sqlalchemy.ext.asyncio import AsyncSession

from app.chains.base import Chain, Missing, TextSettings, booking_off, no_channel, text_field

DEFAULT_TEXT = (
    "Здравствуйте! Сегодня не получилось встретиться. Подобрать вам другое удобное время?"
)
NO_SHOW_TAG = "не пришёл"


class NoShowSettings(TextSettings):
    tag: bool = True
    offer: bool = True
    text: str = text_field(DEFAULT_TEXT)


class NoShow(Chain[NoShowSettings]):
    kind = "no_show"
    title = "Не пришёл"
    when = "Клиент не пришёл на запись"
    then = ("Клиенту ставится метка «не пришёл»", "Бот предлагает другое время")
    events = frozenset({"visit.no_show"})
    steps: ClassVar[dict[str, str]] = {"tag": "Метка «не пришёл»", "offer": "Другое время"}
    settings_model = NoShowSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await booking_off(session) + await no_channel(session)
