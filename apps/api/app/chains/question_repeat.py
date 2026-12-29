from typing import ClassVar

from pydantic import BaseModel

from app.automations.base import Context, web_url
from app.chains.base import Chain, Plan
from app.chains.steps import finish, to_owner
from app.models import ChainStep, ShopEvent, Unanswered

SUMMARY = "Покупатели трижды спросили то, на что у бота нет ответа — добавьте ответ в базу знаний"


class QuestionRepeatSettings(BaseModel):
    telegram: bool = False


class QuestionRepeat(Chain[QuestionRepeatSettings]):
    kind = "question_repeat"
    title = "Вопрос повторяется"
    when = "На один и тот же вопрос бот не ответил уже три раза"
    then = ("Задача вам: добавить ответ в базу знаний, чтобы бот отвечал сам",)
    events = frozenset({"question.repeated"})
    steps: ClassVar[dict[str, str]] = {"task": "Добавить ответ"}
    default_enabled = True
    marketing = False
    settings_model = QuestionRepeatSettings

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: QuestionRepeatSettings
    ) -> list[Plan] | None:
        return [Plan("task", ctx.now, SUMMARY, link_type="unanswered", link_id=event.subject_id)]

    async def run(self, ctx: Context, step: ChainStep, settings: QuestionRepeatSettings) -> None:
        question = await ctx.session.get(Unanswered, step.link_id) if step.link_id else None
        if question is None or question.resolved_at is not None:
            finish(step, "skipped", ctx.now, reason="на вопрос уже ответили")
            return
        to_owner(step, ctx.now, summary=SUMMARY)
        if settings.telegram:
            await ctx.tell(f"{SUMMARY}.\n{web_url(f'/knowledge?question={question.id}')}", "owner")
