from typing import ClassVar

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import ROLES, Recipients
from app.chains.base import Chain, Missing, no_owner_telegram


class SlowLeadSettings(BaseModel):
    minutes: int = Field(default=15, ge=5, le=240)
    recipients: Recipients = "team"


class SlowLead(Chain[SlowLeadSettings]):
    kind = "slow_lead"
    title = "Заявку не взяли"
    when = "Новую заявку никто не взял в работу"
    then = ("Через несколько минут — напоминание в Telegram вам или команде",)
    events = frozenset({"lead.created"})
    steps: ClassVar[dict[str, str]] = {"remind": "Напоминание о заявке"}
    default_enabled = True
    settings_model = SlowLeadSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await no_owner_telegram(session, ROLES["team"])
