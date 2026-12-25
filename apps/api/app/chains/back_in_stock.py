from typing import ClassVar

from sqlalchemy.ext.asyncio import AsyncSession

from app.chains.base import Chain, Missing, TextSettings, empty_catalog, no_channel, text_field

DEFAULT_TEXT = "Здравствуйте! «{товар}» снова в наличии. Оформить для вас?"


class BackInStockSettings(TextSettings):
    text: str = text_field(DEFAULT_TEXT)


class BackInStock(Chain[BackInStockSettings]):
    kind = "back_in_stock"
    title = "Товар снова в наличии"
    when = "Товар, которого не было, снова появился на складе"
    then = (
        "Бот пишет каждому, кто просил сообщить о поступлении",
        "Сначала текст видите вы, если не включена отправка без одобрения",
    )
    events = frozenset({"product.back_in_stock"})
    steps: ClassVar[dict[str, str]] = {"notify": "Сообщить о поступлении"}
    settings_model = BackInStockSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await empty_catalog(session) + await no_channel(session)
