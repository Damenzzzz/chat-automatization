from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

PartOfDay = Literal["morning", "day", "evening"]
PARTS: dict[str, tuple[int, int]] = {"morning": (0, 12), "day": (12, 17), "evening": (17, 24)}

Segment = tuple[time, time]
Interval = tuple[datetime, datetime]


@dataclass(frozen=True)
class DayOff:
    """Исключение в графике: без часов — выходной, с часами — особые часы на эти дни."""

    day_from: date
    day_to: date
    start: time | None = None
    end: time | None = None


def day_segments(
    day: date, weekly: Mapping[int, Sequence[Segment]], exceptions: Iterable[DayOff]
) -> list[Segment]:
    covering = [e for e in exceptions if e.day_from <= day <= e.day_to]
    if any(e.start is None or e.end is None for e in covering):
        return []
    special = [(e.start, e.end) for e in covering if e.start is not None and e.end is not None]
    return sorted(special) if special else sorted(weekly.get(day.weekday(), []))


def overlaps(a: Interval, b: Interval, gap: timedelta = timedelta()) -> bool:
    return a[0] < b[1] + gap and b[0] < a[1] + gap


def free_starts(
    day: date,
    zone: ZoneInfo,
    segments: Sequence[Segment],
    busy: Sequence[Interval],
    *,
    duration_min: int,
    step_min: int,
    buffer_min: int = 0,
    earliest: datetime | None = None,
    part: PartOfDay | None = None,
) -> list[datetime]:
    duration, step = timedelta(minutes=duration_min), timedelta(minutes=max(step_min, 5))
    gap = timedelta(minutes=buffer_min)
    found: list[datetime] = []
    for start_t, end_t in segments:
        start = datetime.combine(day, start_t, tzinfo=zone)
        end = datetime.combine(day, end_t, tzinfo=zone)
        moment = start
        while moment + duration <= end:
            candidate = (moment, moment + duration)
            if (
                (earliest is None or moment >= earliest)
                and in_part(moment, part)
                and not any(overlaps(candidate, b, gap) for b in busy)
            ):
                found.append(moment)
            moment += step
    return sorted(set(found))


def in_part(moment: datetime, part: PartOfDay | None) -> bool:
    if part is None:
        return True
    low, high = PARTS[part]
    return low <= moment.hour < high


def is_free(
    start: datetime,
    end: datetime,
    segments: Sequence[Segment],
    busy: Sequence[Interval],
    *,
    zone: ZoneInfo,
    buffer_min: int = 0,
) -> bool:
    """Отрезок целиком внутри рабочих часов и не задевает чужие записи с учётом буфера."""
    local_start, local_end = start.astimezone(zone), end.astimezone(zone)
    day = local_start.date()
    inside = any(
        datetime.combine(day, a, tzinfo=zone) <= local_start
        and local_end <= datetime.combine(day, b, tzinfo=zone)
        for a, b in segments
    )
    gap = timedelta(minutes=buffer_min)
    return inside and not any(overlaps((start, end), b, gap) for b in busy)
