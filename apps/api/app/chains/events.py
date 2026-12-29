import asyncio
import uuid
from collections.abc import Callable, Coroutine, Mapping
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Protocol

import structlog
from sqlalchemy import event, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.core.queue import get_queue
from app.models import Conversation, ShopEvent, Unanswered
from app.models.chain import EVENT_KINDS
from app.seed import DEMO_TENANT_ID

log = structlog.get_logger()

PROCESS_CHAINS = "process_chains"
PENDING = "chain_tenants"
SUBJECT_TYPES = {
    "leads": "lead",
    "appointments": "appointment",
    "products": "product",
    "tenders": "tender",
    "unanswered": "unanswered",
    "ingest_jobs": "ingest_job",
}
DataValue = int | float | bool | str | None
MAX_TEXT = 64


class Subject(Protocol):
    __tablename__: Any
    id: uuid.UUID
    tenant_id: uuid.UUID


@dataclass(frozen=True)
class Ref:
    tenant_id: uuid.UUID
    type: str
    id: uuid.UUID


def ref_of(subject: Subject | Ref) -> Ref:
    if isinstance(subject, Ref):
        return subject
    if subject.id is None:
        subject.id = uuid.uuid4()
    return Ref(subject.tenant_id, SUBJECT_TYPES[str(subject.__tablename__)], subject.id)


def clean_data(data: Mapping[str, DataValue] | None) -> dict[str, DataValue]:
    """В событие — только id, числа и статусы: имя, телефон или текст сюда не попадут."""
    cleaned: dict[str, DataValue] = {}
    for key, value in (data or {}).items():
        if isinstance(value, str) and len(value) > MAX_TEXT:
            raise ValueError(f"event data {key!r} is too long")
        if value is not None and not isinstance(value, int | float | bool | str):
            raise TypeError(f"event data {key!r} must be a scalar")
        cleaned[key] = value
    return cleaned


def emit(
    session: AsyncSession,
    kind: str,
    subject: Subject | Ref,
    data: Mapping[str, DataValue] | None = None,
) -> ShopEvent | None:
    """Пишет событие в ту же транзакцию, что и само изменение."""
    if kind not in EVENT_KINDS:
        raise ValueError(f"unknown event {kind}")
    ref = ref_of(subject)
    if ref.tenant_id == DEMO_TENANT_ID:
        return None
    row = ShopEvent(
        id=uuid.uuid4(),
        tenant_id=ref.tenant_id,
        kind=kind,
        subject_type=ref.type,
        subject_id=ref.id,
        data=clean_data(data),
    )
    session.add(row)
    session.sync_session.info.setdefault(PENDING, set()).add(ref.tenant_id)
    return row


async def enqueue_chains(tenant_id: uuid.UUID) -> None:
    try:
        await get_queue().enqueue(PROCESS_CHAINS, str(tenant_id), job_id=f"chains:{tenant_id}")
    except Exception as exc:
        log.warning("chains.enqueue_failed", tenant_id=str(tenant_id), error=str(exc))


Kicker = Callable[[uuid.UUID], Coroutine[Any, Any, None]]
_kicker: list[Kicker] = [enqueue_chains]
_running: set[asyncio.Task[None]] = set()


def set_kicker(kicker: Kicker) -> Kicker:
    previous, _kicker[0] = _kicker[0], kicker
    return previous


@event.listens_for(Session, "after_commit")
def _after_commit(session: Session) -> None:
    tenants: set[uuid.UUID] | None = session.info.pop(PENDING, None)
    if not tenants:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    for tenant_id in tenants:
        task = loop.create_task(_kicker[0](tenant_id))
        _running.add(task)
        task.add_done_callback(_running.discard)


@event.listens_for(Session, "after_rollback")
def _after_rollback(session: Session) -> None:
    session.info.pop(PENDING, None)


class Visit(Protocol):
    starts_at: Any
    staff_id: uuid.UUID


def visit_data(appointment: Visit) -> dict[str, DataValue]:
    return {"starts_at": appointment.starts_at.isoformat(), "staff_id": str(appointment.staff_id)}


REPEAT_COUNT = 3
REPEAT_DAYS = 30


def _same_text(column: Any) -> Any:
    return func.lower(func.regexp_replace(func.btrim(column), r"\s+", " ", "g"))


async def note_unanswered(session: AsyncSession, question: Unanswered) -> None:
    """Вопрос без ответа задан в третий раз — событие для владельца."""
    await session.flush()
    count = await session.scalar(
        select(func.count())
        .select_from(Unanswered)
        .join(Conversation, Conversation.id == Unanswered.conversation_id)
        .where(
            Conversation.sandbox.is_(False),
            Unanswered.resolved_at.is_(None),
            Unanswered.created_at > func.now() - timedelta(days=REPEAT_DAYS),
            _same_text(Unanswered.question) == _same_text(literal(question.question)),
        )
    )
    if count == REPEAT_COUNT:
        emit(session, "question.repeated", question, {"count": count})
