"""Вопросы покупателей, на которые бот не ответил. Песочница и проверка бота — не покупатели."""

from datetime import datetime

from sqlalchemy import ColumnElement, select

from app.models import Conversation, Unanswered


def open_questions(since: datetime) -> list[ColumnElement[bool]]:
    sandbox = select(Conversation.id).where(
        Conversation.id == Unanswered.conversation_id, Conversation.sandbox.is_(True)
    )
    return [
        Unanswered.resolved_at.is_(None),
        Unanswered.created_at >= since,
        ~sandbox.exists(),
    ]
