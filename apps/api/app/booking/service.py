import uuid
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import exists, false, func, or_, select, text, true
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.analytics.period import shop_timezone
from app.booking.slots import (
    DayOff,
    Interval,
    PartOfDay,
    Segment,
    day_segments,
    free_starts,
    is_free,
    overlaps,
)
from app.catalog.normalize import name_hash, sku_norm
from app.models import (
    Appointment,
    BookingSettings,
    Product,
    Staff,
    StaffException,
    StaffHours,
    StaffService,
    Tenant,
)
from app.models.booking import ACTIVE_STATUSES

OVERLAP = "no_overlap"
WEEKDAYS = ("пн", "вт", "ср", "чт", "пт", "сб", "вс")
MAX_SCAN_DAYS = 62
SAMPLE_DAYS = 3


@dataclass(frozen=True)
class Rules:
    enabled: bool = False
    step_min: int = 30
    lead_min: int = 60
    horizon_days: int = 14
    buffer_min: int = 0
    default_duration_min: int = 60
    auto_confirm: bool = True


RULE_FIELDS = tuple(Rules.__dataclass_fields__)


async def load_rules(session: AsyncSession) -> Rules:
    row = await session.scalar(select(BookingSettings))
    if row is None:
        return Rules()
    return Rules(**{name: getattr(row, name) for name in RULE_FIELDS})


async def booking_enabled(session: AsyncSession) -> bool:
    return bool(await session.scalar(select(BookingSettings.enabled)))


async def shop_zone(session: AsyncSession) -> ZoneInfo:
    return shop_timezone(await session.scalar(select(Tenant.timezone)))


def duration_of(product: Product | None, rules: Rules) -> int:
    return (product.duration_min if product else None) or rules.default_duration_min


async def find_service(session: AsyncSession, text: str) -> Product | None:
    text = text.strip()
    code = sku_norm(text)
    active = Product.is_active.is_(True)
    exact = await session.scalar(
        select(Product)
        .where(
            active,
            or_(
                Product.sku_norm == code if code else false(),
                Product.name_hash == name_hash(text),
            ),
        )
        .limit(1)
    )
    if exact is not None:
        return exact
    return await session.scalar(
        select(Product)
        .where(active, Product.name.icontains(text, autoescape=True))
        .order_by(func.length(Product.name), Product.id)
        .limit(1)
    )


async def staff_for(
    session: AsyncSession, product_id: uuid.UUID | None, name: str | None = None
) -> list[Staff]:
    any_service = ~exists().where(StaffService.staff_id == Staff.id)
    query = select(Staff).where(Staff.is_active.is_(True))
    if product_id is not None:
        does = exists().where(
            StaffService.staff_id == Staff.id, StaffService.product_id == product_id
        )
        query = query.where(or_(any_service, does))
    if name and name.strip():
        query = query.where(Staff.name.icontains(name.strip(), autoescape=True))
    return list(await session.scalars(query.order_by(Staff.position, Staff.name, Staff.id)))


@dataclass
class Calendar:
    weekly: dict[uuid.UUID, dict[int, list[Segment]]] = field(default_factory=dict)
    offs: dict[uuid.UUID, list[DayOff]] = field(default_factory=dict)
    busy: dict[uuid.UUID, list[Interval]] = field(default_factory=dict)

    def segments(self, staff_id: uuid.UUID, day: date) -> list[Segment]:
        return day_segments(day, self.weekly.get(staff_id, {}), self.offs.get(staff_id, []))


async def load_calendar(
    session: AsyncSession,
    staff_ids: list[uuid.UUID],
    first: datetime,
    last: datetime,
    *,
    skip: uuid.UUID | None = None,
) -> Calendar:
    calendar = Calendar(
        weekly={s: defaultdict(list) for s in staff_ids},
        offs={s: [] for s in staff_ids},
        busy={s: [] for s in staff_ids},
    )
    if not staff_ids:
        return calendar
    for hours in await session.scalars(
        select(StaffHours).where(StaffHours.staff_id.in_(staff_ids))
    ):
        calendar.weekly[hours.staff_id][hours.weekday].append((hours.start_time, hours.end_time))
    offs = await session.scalars(
        select(StaffException).where(
            StaffException.staff_id.in_(staff_ids),
            StaffException.day_to >= (first - timedelta(days=1)).date(),
            StaffException.day_from <= (last + timedelta(days=1)).date(),
        )
    )
    for off in offs:
        calendar.offs[off.staff_id].append(
            DayOff(off.day_from, off.day_to, off.start_time, off.end_time)
        )
    taken = await session.execute(
        select(Appointment.staff_id, Appointment.starts_at, Appointment.ends_at).where(
            Appointment.staff_id.in_(staff_ids),
            Appointment.status.in_(ACTIVE_STATUSES),
            Appointment.starts_at < last + timedelta(days=1),
            Appointment.ends_at > first - timedelta(days=1),
            Appointment.id != skip if skip else true(),
        )
    )
    for staff_id, starts_at, ends_at in taken:
        calendar.busy[staff_id].append((starts_at, ends_at))
    return calendar


@dataclass(frozen=True)
class Slot:
    staff_id: uuid.UUID
    staff_name: str
    starts_at: datetime
    ends_at: datetime


def earliest_start(now: datetime, rules: Rules) -> datetime:
    return now + timedelta(minutes=rules.lead_min)


def last_day(now: datetime, rules: Rules, zone: ZoneInfo) -> date:
    return now.astimezone(zone).date() + timedelta(days=rules.horizon_days)


async def find_slots(
    session: AsyncSession,
    rules: Rules,
    zone: ZoneInfo,
    staff: list[Staff],
    duration_min: int,
    *,
    now: datetime,
    day: date | None = None,
    days: int = 1,
    part: PartOfDay | None = None,
    limit: int = 6,
    skip: uuid.UUID | None = None,
) -> list[Slot]:
    """Свободное время по дням начиная с `day`; одно и то же время — у первого мастера."""
    today = now.astimezone(zone).date()
    first = max(day or today, today)
    final = min(first + timedelta(days=max(days, 1) - 1), last_day(now, rules, zone))
    if final < first or not staff:
        return []
    start = datetime.combine(first, datetime.min.time(), tzinfo=zone)
    end = datetime.combine(final, datetime.max.time(), tzinfo=zone)
    calendar = await load_calendar(session, [s.id for s in staff], start, end, skip=skip)
    found: list[Slot] = []
    current = first
    days_found = 0
    while current <= final and (len(found) < limit or days_found < SAMPLE_DAYS):
        seen: dict[datetime, Slot] = {}
        for person in staff:
            for moment in free_starts(
                current,
                zone,
                calendar.segments(person.id, current),
                calendar.busy[person.id],
                duration_min=duration_min,
                step_min=rules.step_min,
                buffer_min=rules.buffer_min,
                earliest=earliest_start(now, rules),
                part=part,
            ):
                ends = moment + timedelta(minutes=duration_min)
                seen.setdefault(moment, Slot(person.id, person.name, moment, ends))
        found += [seen[k] for k in sorted(seen)]
        days_found += bool(seen)
        current += timedelta(days=1)
    return spread(found, limit)


def spread(slots: list[Slot], limit: int) -> list[Slot]:
    """Не больше `limit` вариантов: из разных дней и из разного времени дня."""
    if len(slots) <= limit:
        return slots
    by_day: dict[date, list[Slot]] = defaultdict(list)
    for slot in slots:
        by_day[slot.starts_at.date()].append(slot)
    days = [by_day[day] for day in sorted(by_day)][:limit]
    share, extra = divmod(limit, len(days))
    return [slot for i, day in enumerate(days) for slot in evenly(day, share + (i < extra))]


def evenly(slots: list[Slot], count: int) -> list[Slot]:
    if len(slots) <= count or count < 2:
        return slots[:count]
    step = (len(slots) - 1) / (count - 1)
    return [slots[round(i * step)] for i in range(count)]


class SlotTakenError(Exception):
    pass


def overlap_error(exc: IntegrityError) -> bool:
    return getattr(exc.driver_exception, "constraint_name", None) == OVERLAP or (
        OVERLAP in str(exc.orig)
    )


async def save_slot(session: AsyncSession, staff_id: uuid.UUID, write: Callable[[], None]) -> bool:
    """Запись времени в точке сохранения: пересечение у мастера запрещает сама база.

    Записи к одному мастеру идут по очереди: одновременные вставки на одно время иначе ждут
    друг друга, и база обрывает одну из них.
    """
    try:
        async with session.begin_nested():
            await session.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                {"key": f"booking:{staff_id}"},
            )
            write()
            await session.flush()
    except IntegrityError as exc:
        if overlap_error(exc):
            return False
        raise
    return True


async def insert_appointment(session: AsyncSession, appointment: Appointment) -> bool:
    return await save_slot(session, appointment.staff_id, lambda: session.add(appointment))


def within_rules(start: datetime, now: datetime, rules: Rules, zone: ZoneInfo) -> bool:
    return earliest_start(now, rules) <= start and start.astimezone(zone).date() <= last_day(
        now, rules, zone
    )


async def place(
    session: AsyncSession,
    rules: Rules,
    zone: ZoneInfo,
    staff: list[Staff],
    start: datetime,
    duration_min: int,
    build: Callable[[Staff, datetime, datetime], Appointment],
    *,
    now: datetime | None,
    dry_run: bool = False,
) -> Appointment:
    """Записывает к первому мастеру, у которого это время свободно.

    `now` задан — запись от бота: время в рабочих часах и по правилам магазина. Без него
    (менеджер в кабинете) проверяется только пересечение. `dry_run` — ничего не сохраняет.
    """
    end = start + timedelta(minutes=duration_min)
    if now is not None and not within_rules(start, now, rules, zone):
        raise SlotTakenError
    calendar = await load_calendar(session, [s.id for s in staff], start, end)
    for person in staff:
        if not fits(calendar, person.id, start, end, rules, zone, strict=now is not None):
            continue
        appointment = build(person, start, end)
        if dry_run or await insert_appointment(session, appointment):
            return appointment
    raise SlotTakenError


def fits(
    calendar: Calendar,
    staff_id: uuid.UUID,
    start: datetime,
    end: datetime,
    rules: Rules,
    zone: ZoneInfo,
    *,
    strict: bool,
) -> bool:
    if not strict:
        return not any(overlaps((start, end), b) for b in calendar.busy[staff_id])
    return is_free(
        start,
        end,
        calendar.segments(staff_id, start.astimezone(zone).date()),
        calendar.busy[staff_id],
        zone=zone,
        buffer_min=rules.buffer_min,
    )


async def move(
    session: AsyncSession,
    rules: Rules,
    zone: ZoneInfo,
    appointment: Appointment,
    start: datetime,
    *,
    now: datetime | None,
    staff_id: uuid.UUID | None = None,
    dry_run: bool = False,
) -> None:
    """Переносит запись; правила как у `place`."""
    staff_id = staff_id or appointment.staff_id
    end = start + (appointment.ends_at - appointment.starts_at)
    if now is not None and not within_rules(start, now, rules, zone):
        raise SlotTakenError
    calendar = await load_calendar(session, [staff_id], start, end, skip=appointment.id)
    if not fits(calendar, staff_id, start, end, rules, zone, strict=now is not None):
        raise SlotTakenError
    if dry_run:
        return

    def write() -> None:
        appointment.staff_id, appointment.starts_at, appointment.ends_at = staff_id, start, end
        appointment.reminded_day_at = appointment.reminded_soon_at = None
        appointment.updated_at = datetime.now(UTC)

    if not await save_slot(session, staff_id, write):
        raise SlotTakenError


def local_label(moment: datetime, zone: ZoneInfo) -> str:
    local = moment.astimezone(zone)
    return f"{local:%d.%m} ({WEEKDAYS[local.weekday()]}) в {local:%H:%M}"


def appointment_number(appointment_id: uuid.UUID) -> str:
    return str(appointment_id)[:8]
