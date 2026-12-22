from dataclasses import dataclass
from datetime import date, timedelta


@dataclass(frozen=True)
class Holiday:
    month: int
    day: int
    title: str


# Праздники с постоянной датой. Курбан айт и Рамазан меняют дату каждый год, их нет в списке.
HOLIDAYS: tuple[Holiday, ...] = (
    Holiday(1, 1, "Новый год"),
    Holiday(1, 7, "Рождество"),
    Holiday(2, 14, "День влюблённых"),
    Holiday(3, 8, "Международный женский день"),
    Holiday(3, 15, "День Конституции"),
    Holiday(3, 21, "Наурыз мейрамы"),
    Holiday(3, 22, "Наурыз мейрамы"),
    Holiday(3, 23, "Наурыз мейрамы"),
    Holiday(5, 1, "День единства народа Казахстана"),
    Holiday(5, 7, "День защитника Отечества"),
    Holiday(5, 9, "День Победы"),
    Holiday(6, 1, "День защиты детей"),
    Holiday(7, 6, "День столицы"),
    Holiday(9, 1, "День знаний"),
    Holiday(10, 25, "День Республики"),
    Holiday(12, 16, "День Независимости"),
    Holiday(12, 31, "Канун Нового года"),
)


def holidays_between(start: date, days: int) -> list[tuple[date, str]]:
    found: list[tuple[date, str]] = []
    for offset in range(days):
        day = start + timedelta(days=offset)
        found.extend((day, h.title) for h in HOLIDAYS if (h.month, h.day) == (day.month, day.day))
    return found
