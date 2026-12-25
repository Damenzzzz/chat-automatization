from datetime import timedelta
from typing import ClassVar

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.prompt import money
from app.automations.base import ROLES, Context, Recipients, web_url
from app.automations.lead_reminders import REMEMBER_SECONDS
from app.chains.base import Chain, Missing, Plan, no_owner_telegram
from app.chains.steps import finish
from app.models import ChainStep, Lead, ShopEvent
from app.routers.leads import lead_number

# Тот же ключ, что у напоминаний о заявках: о заявке напоминаем один раз, кто бы ни успел первым.
REMINDED_KEY = "lead-reminded:{}"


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
    marketing = False
    settings_model = SlowLeadSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await no_owner_telegram(session, ROLES["team"])

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: SlowLeadSettings
    ) -> list[Plan] | None:
        lead = await ctx.session.get(Lead, event.subject_id)
        if lead is None or lead.status != "new":
            return []
        return [
            Plan(
                "remind",
                event.created_at + timedelta(minutes=settings.minutes),
                f"Заявка №{lead_number(lead.id)}: напомним, если её не возьмут"
                f" за {settings.minutes} мин",
                link_type="lead",
                link_id=lead.id,
            )
        ]

    async def run(self, ctx: Context, step: ChainStep, settings: SlowLeadSettings) -> None:
        lead = await ctx.session.get(Lead, step.link_id) if step.link_id else None
        if lead is None or lead.status != "new":
            finish(step, "skipped", ctx.now, reason="заявку уже взяли")
            return
        key = REMINDED_KEY.format(lead.id)
        if not await ctx.deps.redis.set(key, "1", nx=True, ex=REMEMBER_SECONDS):
            finish(step, "skipped", ctx.now, reason="о заявке уже напомнили")
            return
        number = lead_number(lead.id)
        minutes = max(int((ctx.now - lead.created_at).total_seconds() // 60), 1)
        text = (
            f"Заявка №{number} на {money(int(lead.total_kzt or 0))} ждёт уже {minutes} мин —"
            f" никто не взял её в работу.\n{web_url(f'/leads?id={lead.id}')}"
        )
        if not await ctx.tell(text, settings.recipients):
            await ctx.deps.redis.delete(key)
            finish(step, "skipped", ctx.now, reason="Telegram не привязан")
            return
        finish(step, "done", ctx.now, summary=f"Напомнили команде о заявке №{number}")
