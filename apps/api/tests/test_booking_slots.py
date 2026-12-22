from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from app.agent.args import BookAppointmentArgs, parse_clock
from app.booking.service import Slot, spread
from app.booking.slots import DayOff, day_segments, free_starts, is_free

ZONE = ZoneInfo("Asia/Almaty")
DAY = date(2026, 12, 23)  # среда
WEEKLY = {2: [(time(14), time(18)), (time(10), time(13))]}


def at(hour: int, minute: int = 0, day: date = DAY) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=ZONE)


def test_weekly_hours_with_break_are_sorted() -> None:
    assert day_segments(DAY, WEEKLY, []) == [(time(10), time(13)), (time(14), time(18))]
    assert day_segments(DAY + timedelta(days=1), WEEKLY, []) == []


def test_day_off_beats_special_hours() -> None:
    vacation = DayOff(date(2026, 12, 20), date(2026, 12, 25))
    special = DayOff(DAY, DAY, time(9), time(11))
    assert day_segments(DAY, WEEKLY, [vacation, special]) == []
    assert day_segments(DAY, WEEKLY, [special]) == [(time(9), time(11))]
    assert day_segments(DAY + timedelta(days=7), WEEKLY, [special]) == day_segments(DAY, WEEKLY, [])


def test_free_starts_skip_break_busy_and_buffer() -> None:
    segments = day_segments(DAY, WEEKLY, [])
    busy = [(at(11), at(12))]
    starts = free_starts(DAY, ZONE, segments, busy, duration_min=60, step_min=30, buffer_min=15)
    hours = [s.strftime("%H:%M") for s in starts]
    assert "10:00" not in hours  # конец 11:00 упирается в буфер перед чужой записью
    assert "12:00" not in hours  # до 13:00 нужен буфер после записи 11–12
    assert "12:30" not in hours  # не влезает до перерыва
    assert hours[:2] == ["14:00", "14:30"] and hours[-1] == "17:00"


def test_free_starts_respect_earliest_and_part_of_day() -> None:
    segments = day_segments(DAY, WEEKLY, [])
    starts = free_starts(
        DAY, ZONE, segments, [], duration_min=30, step_min=60, earliest=at(12), part="day"
    )
    assert [s.hour for s in starts] == [12, 14, 15, 16]
    evening = free_starts(DAY, ZONE, segments, [], duration_min=30, step_min=60, part="evening")
    assert [s.hour for s in evening] == [17]


def test_is_free_checks_hours_and_overlap() -> None:
    segments = day_segments(DAY, WEEKLY, [])
    assert is_free(at(14), at(15), segments, [], zone=ZONE)
    assert not is_free(at(12, 30), at(13, 30), segments, [], zone=ZONE)
    assert not is_free(at(14), at(15), segments, [(at(14, 30), at(15, 30))], zone=ZONE)
    assert not is_free(at(15), at(16), segments, [(at(14), at(15))], zone=ZONE, buffer_min=10)


def test_spread_takes_from_different_days() -> None:
    slots = [
        Slot(staff_id=None, staff_name="А", starts_at=at(h, day=d), ends_at=at(h + 1, day=d))  # type: ignore[arg-type]
        for d in (DAY, DAY + timedelta(days=1))
        for h in (10, 11, 12, 14)
    ]
    picked = spread(slots, 4)
    assert len(picked) == 4
    assert {s.starts_at.date() for s in picked} == {DAY, DAY + timedelta(days=1)}


def test_clock_parsing() -> None:
    assert parse_clock("9.30") == "09:30"
    assert parse_clock("15") == "15:00"
    assert parse_clock(16) == "16:00"
    args = BookAppointmentArgs.model_validate(
        {
            "service": "Стрижка",
            "date": "2026-12-23",
            "time": "15:00",
            "contact_phone": "+77011234567",
        }
    )
    assert args.time == "15:00"
