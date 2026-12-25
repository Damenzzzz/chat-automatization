import uuid
from contextlib import AbstractAsyncContextManager
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.items import ToolOutcome, product_item
from app.auth.identity import normalize_phone
from app.booking.service import (
    Rules,
    Slot,
    SlotTakenError,
    appointment_number,
    duration_of,
    find_service,
    find_slots,
    load_rules,
    local_label,
    move,
    place,
    shop_zone,
    staff_for,
)
from app.booking.slots import PartOfDay, in_part
from app.chains.events import emit, visit_data
from app.core.poke import poke
from app.core.queue import Queue
from app.db.session import tenant_session
from app.integrations.events import enqueue_leads
from app.llm import Tool
from app.models import Appointment, Conversation, Lead, Product, Staff
from app.models.booking import ACTIVE_STATUSES

BOOKING_TOOLS = [
    Tool(
        "find_slots",
        "Свободное время для записи на услугу. Называй покупателю только время из ответа.",
        {
            "type": "object",
            "properties": {
                "service": {"type": "string", "description": "артикул или название услуги"},
                "date": {"type": "string", "description": "желаемый день, YYYY-MM-DD"},
                "part_of_day": {"type": "string", "enum": ["morning", "day", "evening"]},
                "staff": {"type": "string", "description": "имя мастера, если покупатель просит"},
            },
            "required": ["service"],
        },
    ),
    Tool(
        "book_appointment",
        "Записать покупателя на услугу на время из find_slots, когда он выбрал время и оставил"
        " телефон. Менеджер получит уведомление.",
        {
            "type": "object",
            "properties": {
                "service": {"type": "string"},
                "date": {"type": "string", "description": "YYYY-MM-DD"},
                "time": {"type": "string", "description": "HH:MM"},
                "staff": {"type": "string"},
                "contact_phone": {"type": "string"},
                "contact_name": {"type": "string"},
                "comment": {"type": "string"},
            },
            "required": ["service", "date", "time", "contact_phone"],
        },
    ),
    Tool(
        "cancel_appointment",
        "Отменить запись этого покупателя.",
        {
            "type": "object",
            "properties": {"number": {"type": "string", "description": "номер записи"}},
        },
    ),
    Tool(
        "move_appointment",
        "Перенести запись этого покупателя на другое время из find_slots.",
        {
            "type": "object",
            "properties": {
                "date": {"type": "string", "description": "YYYY-MM-DD"},
                "time": {"type": "string", "description": "HH:MM"},
                "number": {"type": "string", "description": "номер записи"},
            },
            "required": ["date", "time"],
        },
    ),
]
BOOKING_TOOL_NAMES = frozenset(tool.name for tool in BOOKING_TOOLS)

DISABLED = "запись через бота выключена: собери данные и вызови create_lead"
ALTERNATIVE_DAYS = 7
DAY_SLOTS = 60
SAMPLE = "это примеры, а не всё свободное время: на конкретный день вызови find_slots с date"
STATUS_TEXT = {
    "booked": "запись подтверждена",
    "pending": "запись ждёт подтверждения администратора",
}


def utcnow() -> datetime:
    return datetime.now(UTC)


def slot_item(slot: Slot, zone: ZoneInfo) -> dict[str, Any]:
    local = slot.starts_at.astimezone(zone)
    return {
        "type": "slot",
        "id": f"{slot.staff_id}:{slot.starts_at.isoformat()}",
        "date": local.date().isoformat(),
        "time": f"{local:%H:%M}",
        "staff": slot.staff_name,
    }


def public_slots(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Свободное время по дням и мастерам: полный день в развёрнутом виде слишком длинный."""
    grouped: dict[tuple[str, str], list[str]] = {}
    for item in items:
        grouped.setdefault((item["date"], item["staff"]), []).append(item["time"])
    return [
        {"date": day, "day": day_label(date.fromisoformat(day)), "staff": staff, "times": times}
        for (day, staff), times in grouped.items()
    ]


def day_label(day: date) -> str:
    return f"{('пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс')[day.weekday()]}, {day:%d.%m}"


def appointment_item(
    appointment: Appointment, staff_name: str, zone: ZoneInfo, *, sandbox: bool = False
) -> dict[str, Any]:
    local = appointment.starts_at.astimezone(zone)
    number = "проверка" if sandbox else appointment_number(appointment.id)
    return {
        "type": "appointment",
        "id": str(appointment.id),
        "number": number,
        "date": local.date().isoformat(),
        "time": f"{local:%H:%M}",
        "end": f"{appointment.ends_at.astimezone(zone):%H:%M}",
        "staff": staff_name,
        "service": appointment.service_name,
        "status": appointment.status,
    }


def public_appointment(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "number": item["number"],
        "service": item["service"],
        "date": item["date"],
        "time": item["time"],
        "staff": item["staff"],
        "status": STATUS_TEXT.get(item["status"], item["status"]),
    }


def parse_start(day: str, clock: str, zone: ZoneInfo) -> datetime:
    hours, minutes = clock.split(":")
    return datetime.combine(date.fromisoformat(day), time(int(hours), int(minutes)), tzinfo=zone)


class BookingTools:
    """Инструменты записи; смешиваются в `ToolBox` и пользуются его полями."""

    tenant_id: uuid.UUID
    conversation_id: uuid.UUID
    sandbox: bool

    queue: Queue

    async def notify(self, event: str, payload: dict[str, Any]) -> None: ...

    async def booked(self, lead_id: uuid.UUID) -> None:
        await enqueue_leads(self.queue, self.tenant_id, "lead.created", [lead_id])
        await poke(self.tenant_id)

    async def session_rules(self, session: AsyncSession) -> Rules | None:
        rules = await load_rules(session)
        return rules if rules.enabled else None

    async def slots_for(
        self,
        session: AsyncSession,
        rules: Rules,
        zone: ZoneInfo,
        product: Product,
        staff: list[Staff],
        *,
        day: date | None,
        part: PartOfDay | None,
        skip: uuid.UUID | None = None,
    ) -> tuple[list[Slot], str | None]:
        now, duration = utcnow(), duration_of(product, rules)
        if day is not None:
            free = await find_slots(
                session, rules, zone, staff, duration, now=now, day=day, limit=DAY_SLOTS, skip=skip
            )
            wanted = [s for s in free if in_part(s.starts_at.astimezone(zone), part)]
            if wanted:
                return wanted, None
            if free:
                return free, "в это время дня всё занято: предложи другое время этого же дня"
            nearby = await find_slots(
                session,
                rules,
                zone,
                staff,
                duration,
                now=now,
                day=day + timedelta(days=1),
                days=ALTERNATIVE_DAYS,
                part=part,
                skip=skip,
            )
            return nearby, f"на {day:%d.%m} свободного времени нет: предложи ближайшие дни"
        found = await find_slots(
            session,
            rules,
            zone,
            staff,
            duration,
            now=now,
            days=rules.horizon_days,
            skip=skip,
            part=part,
        )
        return found, SAMPLE

    async def find_slots(
        self,
        service: str,
        date: str | None = None,
        part_of_day: PartOfDay | None = None,
        staff: str | None = None,
    ) -> ToolOutcome:
        async with self.session() as session:
            rules = await self.session_rules(session)
            if rules is None:
                return ToolOutcome({"error": DISABLED})
            product = await find_service(session, service)
            if product is None:
                return ToolOutcome(
                    {"error": f"услуга «{service}» не найдена: найди её через search_products"}
                )
            people = await staff_for(session, product.id, staff)
            if not people:
                return ToolOutcome({"error": no_staff(staff)})
            zone = await shop_zone(session)
            day = datetime.fromisoformat(date).date() if date else None
            found, note = await self.slots_for(
                session, rules, zone, product, people, day=day, part=part_of_day
            )
        items = [slot_item(slot, zone) for slot in found]
        result: dict[str, Any] = {
            "service": product.name,
            "price": product.price,
            "duration_min": duration_of(product, rules),
            "slots": public_slots(items),
        }
        if not found:
            note = (
                f"свободного времени в ближайшие {rules.horizon_days} дн. нет: предложи"
                " оставить заявку (create_lead) или позвать менеджера"
            )
        if note:
            result["note"] = note
        return ToolOutcome(result, [product_item(product), *items])

    async def book_appointment(
        self,
        service: str,
        date: str,
        time: str,
        contact_phone: str,
        staff: str | None = None,
        contact_name: str | None = None,
        comment: str | None = None,
    ) -> ToolOutcome:
        try:
            phone = normalize_phone(contact_phone)
        except ValueError:
            return ToolOutcome({"error": "телефон не распознан, попроси номер в формате +7…"})
        async with self.session() as session:
            rules = await self.session_rules(session)
            if rules is None:
                return ToolOutcome({"error": DISABLED})
            product = await find_service(session, service)
            if product is None:
                return ToolOutcome({"error": f"услуга «{service}» не найдена"})
            people = await staff_for(session, product.id, staff)
            if not people:
                return ToolOutcome({"error": no_staff(staff)})
            zone = await shop_zone(session)
            start = parse_start(date, time, zone)
            repeated = await self.same_booking(session, product.id, start)
            if repeated is not None:
                item = appointment_item(repeated, await staff_name(session, repeated), zone)
                result = public_appointment(item) | {"note": "эта запись уже оформлена"}
                return ToolOutcome(result, [product_item(product), item])
            customer_id = await session.scalar(
                select(Conversation.customer_id).where(Conversation.id == self.conversation_id)
            )
            status = "booked" if rules.auto_confirm else "pending"

            def build(person: Staff, begins: datetime, ends: datetime) -> Appointment:
                return Appointment(
                    id=uuid.uuid4(),
                    tenant_id=self.tenant_id,
                    staff_id=person.id,
                    product_id=product.id,
                    customer_id=customer_id,
                    conversation_id=self.conversation_id,
                    starts_at=begins,
                    ends_at=ends,
                    status=status,
                    created_by="bot",
                    service_name=product.name,
                    customer_name=contact_name,
                    customer_phone=phone,
                    note=comment,
                )

            try:
                appointment = await place(
                    session,
                    rules,
                    zone,
                    people,
                    start,
                    duration_of(product, rules),
                    build,
                    now=utcnow(),
                    dry_run=self.sandbox,
                )
            except SlotTakenError:
                found, _ = await self.slots_for(
                    session, rules, zone, product, people, day=start.date(), part=None
                )
                items = [slot_item(slot, zone) for slot in found]
                return ToolOutcome(
                    {
                        "error": f"время {time} {date} уже занято или недоступно: извинись и"
                        " предложи другое время из slots",
                        "slots": public_slots(items),
                    },
                    [product_item(product), *items],
                )
            person_name = next(p.name for p in people if p.id == appointment.staff_id)
            lead = None
            if not self.sandbox:
                lead = Lead(
                    tenant_id=self.tenant_id,
                    conversation_id=self.conversation_id,
                    items=[
                        {"sku": product.sku, "name": product.name, "qty": 1, "price": product.price}
                    ],
                    total_kzt=product.price or 0,
                    contact_phone=phone,
                    contact_name=contact_name,
                    delivery_at=start,
                    delivery_note=f"Запись {local_label(start, zone)}, мастер {person_name}",
                    comment=comment,
                )
                session.add(lead)
                emit(session, "lead.created", lead)
                await session.flush()
                appointment.lead_id = lead.id
            item = appointment_item(appointment, person_name, zone, sandbox=self.sandbox)
            payload = {
                "total_kzt": product.price or 0,
                "service": product.name,
                "when": local_label(start, zone),
                "staff": person_name,
                "status": status,
            }
        context = [product_item(product), item]
        if lead is not None:
            context.append(
                {
                    "type": "lead",
                    "id": str(lead.id),
                    "number": str(lead.id)[:8],
                    "total_kzt": lead.total_kzt,
                }
            )
            await self.booked(lead.id)
            await self.notify("booking.created", payload)
        result = public_appointment(item)
        if self.sandbox:
            result["note"] = "песочница: запись не сохранена"
        return ToolOutcome(result, context)

    async def same_booking(
        self, session: AsyncSession, product_id: uuid.UUID, start: datetime
    ) -> Appointment | None:
        if self.sandbox:
            return None
        return await session.scalar(
            select(Appointment).where(
                Appointment.conversation_id == self.conversation_id,
                Appointment.product_id == product_id,
                Appointment.starts_at == start,
                Appointment.status.in_(ACTIVE_STATUSES),
            )
        )

    async def own_appointment(
        self, session: AsyncSession, number: str | None
    ) -> tuple[Appointment | None, str | None]:
        rows = list(
            await session.scalars(
                select(Appointment)
                .where(
                    Appointment.conversation_id == self.conversation_id,
                    Appointment.status.in_(ACTIVE_STATUSES),
                    Appointment.starts_at > utcnow(),
                )
                .order_by(Appointment.starts_at)
                .with_for_update()
            )
        )
        if number and number.strip():
            code = number.strip().lstrip("№#").lower()
            rows = [row for row in rows if str(row.id).startswith(code)]
        if not rows:
            return None, "у покупателя нет предстоящих записей в этом диалоге"
        if len(rows) > 1:
            zone = await shop_zone(session)
            listed = "; ".join(
                f"№{appointment_number(r.id)} — {r.service_name}, {local_label(r.starts_at, zone)}"
                for r in rows
            )
            return None, f"записей несколько, уточни номер: {listed}"
        return rows[0], None

    async def cancel_appointment(self, number: str | None = None) -> ToolOutcome:
        async with self.session() as session:
            if await self.session_rules(session) is None:
                return ToolOutcome({"error": DISABLED})
            appointment, error = await self.own_appointment(session, number)
            if appointment is None:
                return ToolOutcome({"error": error})
            zone = await shop_zone(session)
            name = await staff_name(session, appointment)
            payload = {
                "service": appointment.service_name,
                "when": local_label(appointment.starts_at, zone),
                "staff": name,
            }
            if not self.sandbox:
                appointment.status = "cancelled"
                appointment.updated_at = utcnow()
                emit(session, "visit.cancelled", appointment, visit_data(appointment))
            item = appointment_item(appointment, name, zone)
        if not self.sandbox:
            await poke(self.tenant_id)
            await self.notify("booking.cancelled", payload)
        return ToolOutcome(public_appointment(item) | {"status": "запись отменена"}, [item])

    async def move_appointment(
        self, date: str, time: str, number: str | None = None
    ) -> ToolOutcome:
        async with self.session() as session:
            rules = await self.session_rules(session)
            if rules is None:
                return ToolOutcome({"error": DISABLED})
            appointment, error = await self.own_appointment(session, number)
            if appointment is None:
                return ToolOutcome({"error": error})
            zone = await shop_zone(session)
            start = parse_start(date, time, zone)
            before = local_label(appointment.starts_at, zone)
            previous = visit_data(appointment)
            try:
                await move(
                    session, rules, zone, appointment, start, now=utcnow(), dry_run=self.sandbox
                )
            except SlotTakenError:
                person = await session.get(Staff, appointment.staff_id)
                product = (
                    await session.get(Product, appointment.product_id)
                    if appointment.product_id
                    else None
                )
                found: list[Slot] = []
                if person is not None and product is not None:
                    found, _ = await self.slots_for(
                        session,
                        rules,
                        zone,
                        product,
                        [person],
                        day=start.date(),
                        part=None,
                        skip=appointment.id,
                    )
                items = [slot_item(slot, zone) for slot in found]
                return ToolOutcome(
                    {
                        "error": f"время {time} {date} у мастера занято или недоступно:"
                        " предложи другое время из slots",
                        "slots": public_slots(items),
                    },
                    items,
                )
            if not self.sandbox:
                emit(session, "visit.moved", appointment, previous)
            name = await staff_name(session, appointment)
            item = appointment_item(appointment, name, zone)
            if self.sandbox:
                item |= {"date": start.date().isoformat(), "time": f"{start:%H:%M}"}
            payload = {
                "service": appointment.service_name,
                "before": before,
                "when": local_label(start, zone),
                "staff": name,
            }
        if not self.sandbox:
            await poke(self.tenant_id)
            await self.notify("booking.moved", payload)
        return ToolOutcome(public_appointment(item) | {"note": "запись перенесена"}, [item])

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return tenant_session(self.tenant_id)


def no_staff(name: str | None) -> str:
    if name:
        return f"мастера «{name}» нет или он не делает эту услугу: предложи другого мастера"
    return "на эту услугу нет мастеров в расписании: предложи оставить заявку (create_lead)"


async def staff_name(session: AsyncSession, appointment: Appointment) -> str:
    person = await session.get(Staff, appointment.staff_id)
    return person.name if person else ""
