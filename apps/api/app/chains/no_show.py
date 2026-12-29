from typing import ClassVar

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import Context
from app.chains.base import Chain, Missing, Plan, TextSettings, booking_off, no_channel, text_field
from app.chains.lookup import add_tag, has_future_visit, visit_customer
from app.chains.steps import finish, localized, message_step
from app.models import Appointment, ChainStep, Customer, ShopEvent

DEFAULT_TEXT = (
    "Здравствуйте! Сегодня не получилось встретиться. Подобрать вам другое удобное время?"
)
KAZAKH_TEXT = "Сәлеметсіз бе! Бүгін кездесе алмадық. Басқа ыңғайлы уақыт таңдап берейік пе?"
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

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: NoShowSettings
    ) -> list[Plan] | None:
        appointment = await ctx.session.get(Appointment, event.subject_id)
        found = await visit_customer(ctx.session, appointment) if appointment else None
        if appointment is None or found is None:
            return []
        customer_id, conversation_id = found
        details = {"conversation_id": str(conversation_id)} if conversation_id else {}
        plans = []
        if settings.tag:
            plans.append(
                Plan(
                    "tag", ctx.now, "Метка «не пришёл»", customer_id, "appointment", appointment.id
                )
            )
        if settings.offer:
            plans.append(
                Plan(
                    "offer",
                    ctx.now,
                    "Предложим другое время",
                    customer_id,
                    "appointment",
                    appointment.id,
                    details,
                )
            )
        return plans

    async def run(self, ctx: Context, step: ChainStep, settings: NoShowSettings) -> None:
        appointment = await ctx.session.get(Appointment, step.link_id) if step.link_id else None
        if appointment is None or appointment.status != "no_show":
            finish(step, "skipped", ctx.now, reason="визит больше не отмечен как неявка")
            return
        assert step.customer_id is not None  # noqa: S101
        if step.step == "tag":
            result = await add_tag(ctx.session, step.customer_id, NO_SHOW_TAG)
            if result == "added":
                finish(step, "done", ctx.now, summary=f"Метка «{NO_SHOW_TAG}»")
            else:
                finish(step, "skipped", ctx.now, reason="метка уже есть или их больше 20")
            return
        if await has_future_visit(ctx.session, step.customer_id, ctx.now):
            finish(step, "skipped", ctx.now, reason="клиент уже записался сам")
            return
        lang = await ctx.session.scalar(
            select(Customer.lang).where(Customer.id == step.customer_id)
        )
        text = localized(settings.text, DEFAULT_TEXT, KAZAKH_TEXT, lang)
        await message_step(ctx, step, text, mode=settings.mode)
