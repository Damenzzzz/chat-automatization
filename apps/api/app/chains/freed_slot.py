from datetime import datetime, timedelta
from typing import ClassVar

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import Context
from app.booking.service import shop_zone
from app.chains.base import Chain, Missing, Plan, booking_off
from app.chains.lookup import draft_post
from app.chains.steps import finish, to_owner
from app.models import Appointment, ChainStep, ShopEvent, Staff
from app.models.booking import ACTIVE_STATUSES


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
    marketing = False
    settings_model = FreedSlotSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await booking_off(session)

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: FreedSlotSettings
    ) -> list[Plan] | None:
        appointment = await ctx.session.get(Appointment, event.subject_id)
        start_text, staff_id = event.data.get("starts_at"), event.data.get("staff_id")
        if appointment is None or not start_text or not staff_id:
            return []
        start = datetime.fromisoformat(str(start_text))
        left = start - event.created_at
        if left <= timedelta() or left > timedelta(hours=settings.hours_before):
            return []
        minutes = int((appointment.ends_at - appointment.starts_at).total_seconds() // 60)
        local = start.astimezone(await shop_zone(ctx.session))
        return [
            Plan(
                "task",
                ctx.now,
                f"Освободилось окно {local:%d.%m} в {local:%H:%M}",
                link_type="appointment",
                link_id=appointment.id,
                details={"starts_at": start.isoformat(), "staff_id": staff_id, "minutes": minutes},
            )
        ]

    async def run(self, ctx: Context, step: ChainStep, settings: FreedSlotSettings) -> None:
        details = step.details or {}
        start = datetime.fromisoformat(details["starts_at"])
        end = start + timedelta(minutes=int(details.get("minutes") or 60))
        if start <= ctx.now:
            finish(step, "skipped", ctx.now, reason="время уже прошло")
            return
        taken = await ctx.session.scalar(
            select(Appointment.id)
            .where(
                Appointment.staff_id == details["staff_id"],
                Appointment.status.in_(ACTIVE_STATUSES),
                Appointment.starts_at < end,
                Appointment.ends_at > start,
            )
            .limit(1)
        )
        if taken:
            finish(step, "skipped", ctx.now, reason="окно уже заняли")
            return
        staff = await ctx.session.scalar(select(Staff.name).where(Staff.id == details["staff_id"]))
        local = start.astimezone(await shop_zone(ctx.session))
        when = f"{local:%d.%m} в {local:%H:%M}"
        summary = f"Освободилось окно {when}" + (f", мастер {staff}" if staff else "")
        if not settings.post_draft:
            to_owner(step, ctx.now, summary=summary + ". Предложите его клиентам")
            return
        body = (
            f"Освободилось время {when}"
            + (f" у мастера {staff}" if staff else "")
            + ". Успейте записаться — напишите нам!"
        )
        post = draft_post(ctx.session, ctx.tenant_id, f"Свободное окно {when}", body)
        to_owner(
            step,
            ctx.now,
            summary=summary + ". Черновик поста готов",
            link=("post", post.id),
        )
