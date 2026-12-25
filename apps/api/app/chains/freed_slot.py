from typing import ClassVar

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.chains.base import Chain, Missing, booking_off


class FreedSlotSettings(BaseModel):
    hours_before: int = Field(default=24, ge=1, le=168)
    post_draft: bool = True


class FreedSlot(Chain[FreedSlotSettings]):
    kind = "freed_slot"
    title = "Освободилось окно"
    when = "Запись отменили или перенесли незадолго до начала"
    then = (
        "Задача вам: освободилось время, его можно предложить другим",
        "Черновик поста о свободном окне",
    )
    events = frozenset({"visit.cancelled", "visit.moved"})
    steps: ClassVar[dict[str, str]] = {"task": "Освободилось окно"}
    default_enabled = True
    settings_model = FreedSlotSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await booking_off(session)
