from typing import ClassVar

from pydantic import BaseModel

from app.chains.base import Chain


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
    settings_model = QuestionRepeatSettings
