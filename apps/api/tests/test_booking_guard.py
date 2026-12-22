from typing import Any

from app.agent.guard import check_reply
from app.agent.nodes import AgentNodes
from app.agent.prompt import ShopProfile, system_prompt

BOOKING = ShopProfile(name="Салон Айя", niche="салон красоты", booking=True)
PLAIN = ShopProfile(name="Салон Айя", niche="салон красоты")
SERVICE = {
    "type": "product",
    "id": "p1",
    "sku": None,
    "sku_norm": None,
    "name": "Стрижка женская",
    "price": 8000,
    "stock": None,
}


def slot(time: str) -> dict[str, Any]:
    return {
        "type": "slot",
        "id": f"s:{time}",
        "date": "2026-12-23",
        "time": time,
        "staff": "Айгуль",
    }


KB_HOURS = {
    "type": "kb",
    "id": "k1",
    "source": "faq",
    "title": "График",
    "text": "Работаем ежедневно с 10:00 до 20:00.",
}


def errors(reply: str, context: list[dict[str, Any]], **kwargs: Any) -> list[str]:
    return check_reply(reply, context, kwargs.pop("profile", BOOKING), **kwargs).errors


def test_offered_time_passes_in_russian() -> None:
    assert errors("Завтра в 15:00 свободно у Айгуль, записать вас?", [SERVICE, slot("15:00")]) == []


def test_invented_time_is_rejected_in_russian() -> None:
    found = errors("Завтра в 15:00 свободно, записать вас?", [SERVICE, slot("16:30")])
    assert found and "15:00" in found[0]


def test_hour_words_in_kazakh() -> None:
    reply = "Ертең сағат үште бос уақыт бар, жазып қояйын ба?"
    assert errors(reply, [SERVICE, slot("15:00")], lang="kk") == []
    found = errors(reply, [SERVICE, slot("16:00")], lang="kk")
    assert found and "сағат үш" in found[0]


def test_russian_hour_without_minutes() -> None:
    assert errors("Можно завтра в 3 часа дня.", [slot("15:00")]) == []
    assert errors("Можно завтра в 4 часа дня.", [slot("15:00")])


def test_working_hours_from_knowledge_base_are_allowed() -> None:
    reply = "Мы работаем с 10:00 до 20:00, свободно завтра в 15:00."
    assert errors(reply, [KB_HOURS, slot("15:00")]) == []


def test_customer_time_can_be_refused_but_not_promised() -> None:
    asked = "Можно на 15:00?"
    refused = "В 15:00 уже занято, есть 16:30."
    assert errors(refused, [slot("16:30")], customer_text=asked) == []
    assert errors("Да, 15:00 свободно.", [slot("16:30")], customer_text=asked)


def test_bare_hour_from_customer_can_be_refused() -> None:
    refused = "На 12:00 занято, есть 16:30."
    assert not errors(refused, [slot("16:30")], customer_text="Можно завтра в 12 на стрижку?")
    kazakh = "Өкінішке қарай, 12:00 бос емес, 16:30 бос."
    assert not errors(kazakh, [slot("16:30")], customer_text="Ертең 12-ге бола ма?")
    assert errors(refused, [slot("16:30")], customer_text="Мой номер 87011234567")
    assert errors("Записал вас на 12:00.", [slot("16:30")], customer_text="Можно в 12?")


def test_booked_appointment_time_is_allowed() -> None:
    item = {
        "type": "appointment",
        "id": "a1",
        "number": "1a2b3c4d",
        "date": "2026-12-23",
        "time": "15:00",
        "end": "16:00",
        "staff": "Айгуль",
        "status": "booked",
    }
    assert errors("Записала вас на 23.12 в 15:00, до 16:00.", [item]) == []


def test_without_booking_times_are_not_checked() -> None:
    reply = "Доставим завтра к 15:00, менеджер подтвердит."
    assert errors(reply, [], profile=PLAIN, customer_text="к 15:00") == []
    assert errors("Мастер свободен в 17:30, время подтвердит менеджер.", [], profile=PLAIN) == []


def test_prompt_switches_to_booking_tools() -> None:
    assert "find_slots" in system_prompt(BOOKING)
    assert "find_slots" not in system_prompt(PLAIN)


def test_missing_knowledge_does_not_stop_booking() -> None:
    nodes = AgentNodes.__new__(AgentNodes)
    state: Any = {"intent": "policy", "context": []}
    assert "find_slots" in " ".join(nodes.notes(state, False, booking=True))
    assert "find_slots" not in " ".join(nodes.notes(state, False))
