from typing import ClassVar

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.chains.base import Chain, Missing, empty_catalog


class NewProductSettings(BaseModel):
    batch: int = Field(default=5, ge=1, le=50)


class NewProduct(Chain[NewProductSettings]):
    kind = "new_product"
    title = "Новый товар"
    when = "В каталоге появился новый товар"
    then = (
        "Черновик поста о новинке",
        "Если импорт добавил сразу много товаров — одна задача вместо десятков черновиков",
    )
    events = frozenset({"product.created"})
    steps: ClassVar[dict[str, str]] = {"post": "Пост о новинке", "batch": "Новые товары"}
    settings_model = NewProductSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await empty_catalog(session)
