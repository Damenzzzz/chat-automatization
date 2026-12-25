from datetime import timedelta
from typing import ClassVar

from pydantic import Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import Context
from app.chains.base import Chain, Missing, Plan, TextSettings, booking_off, no_channel, text_field
from app.chains.lookup import has_future_visit, visit_customer
from app.chains.steps import finish, localized, message_step
from app.models import Appointment, ChainStep, Customer, ShopEvent

THANKS_TEXT = (
    "Здравствуйте! Спасибо, что пришли к нам. Как вам результат? Будем рады короткому отзыву."
)
THANKS_KK = "Сәлеметсіз бе! Бізге келгеніңізге рахмет. Нәтиже ұнады ма? Қысқа пікіріңізді күтеміз."
REPEAT_TEXT = "Здравствуйте! Прошло уже несколько недель после визита. Записать вас снова?"
REPEAT_KK = "Сәлеметсіз бе! Соңғы келгеніңізге бірнеше апта болды. Қайта жазып қояйық па?"


class AfterVisitSettings(TextSettings):
    thanks_hours: int = Field(default=3, ge=1, le=72)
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

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: AfterVisitSettings
    ) -> list[Plan] | None:
        appointment = await ctx.session.get(Appointment, event.subject_id)
        found = await visit_customer(ctx.session, appointment) if appointment else None
        if appointment is None or found is None:
            return []
        customer_id, conversation_id = found
        details = {"conversation_id": str(conversation_id)} if conversation_id else {}
        plans = [
            Plan(
                "thanks",
                ctx.now + timedelta(hours=settings.thanks_hours),
                f"Поблагодарим через {settings.thanks_hours} ч",
                customer_id,
                "appointment",
                appointment.id,
                details,
            )
        ]
        if settings.repeat_weeks:
            plans.append(
                Plan(
                    "repeat",
                    ctx.now + timedelta(weeks=settings.repeat_weeks),
                    f"Предложим записаться снова через {settings.repeat_weeks} нед.",
                    customer_id,
                    "appointment",
                    appointment.id,
                    details,
                )
            )
        return plans

    async def run(self, ctx: Context, step: ChainStep, settings: AfterVisitSettings) -> None:
        appointment = await ctx.session.get(Appointment, step.link_id) if step.link_id else None
        if appointment is None or appointment.status != "done":
            finish(step, "skipped", ctx.now, reason="визит больше не отмечен")
            return
        assert step.customer_id is not None  # noqa: S101
        lang = await ctx.session.scalar(
            select(Customer.lang).where(Customer.id == step.customer_id)
        )
        if step.step == "thanks":
            text = localized(settings.thanks_text, THANKS_TEXT, THANKS_KK, lang)
        else:
            if await has_future_visit(ctx.session, step.customer_id, ctx.now):
                finish(step, "skipped", ctx.now, reason="клиент уже записался сам")
                return
            text = localized(settings.repeat_text, REPEAT_TEXT, REPEAT_KK, lang)
        await message_step(ctx, step, text, mode=settings.mode)
