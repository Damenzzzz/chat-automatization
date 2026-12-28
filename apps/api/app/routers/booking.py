import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import delete, exists, select

from app.auth.deps import Principal, TenantDb, require_role
from app.booking.service import (
    RULE_FIELDS,
    SlotTakenError,
    appointment_number,
    duration_of,
    find_slots,
    insert_appointment,
    load_rules,
    move,
    shop_zone,
    staff_for,
)
from app.chains.events import emit, visit_data
from app.core.poke import poke
from app.customers import load_customer
from app.models import (
    Appointment,
    BookingSettings,
    Product,
    Staff,
    StaffException,
    StaffHours,
    StaffService,
)
from app.models.booking import ACTIVE_STATUSES

router = APIRouter(prefix="/booking", tags=["booking"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
Status = Literal["pending", "booked", "done", "no_show", "cancelled"]
MAX_DAYS = 31
VISIT_EVENTS = {"cancelled": "visit.cancelled", "done": "visit.done", "no_show": "visit.no_show"}


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RulesIn(Strict):
    enabled: bool = False
    step_min: int = Field(30, ge=5, le=240)
    lead_min: int = Field(60, ge=0, le=7 * 24 * 60)
    horizon_days: int = Field(14, ge=1, le=120)
    buffer_min: int = Field(0, ge=0, le=240)
    default_duration_min: int = Field(60, ge=5, le=1440)
    auto_confirm: bool = True


class RulesOut(RulesIn):
    model_config = ConfigDict(extra="ignore")
    timezone: str


class HoursIn(Strict):
    weekday: int = Field(ge=0, le=6)
    start: time
    end: time

    @model_validator(mode="after")
    def ordered(self) -> "HoursIn":
        if self.start >= self.end:
            raise ValueError("start must be before end")
        return self


class StaffIn(Strict):
    name: str = Field(min_length=1, max_length=100)
    is_active: bool = True
    position: int = Field(0, ge=0, le=1000)
    product_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)
    hours: list[HoursIn] = Field(default_factory=list, max_length=70)


class ExceptionIn(Strict):
    day_from: date
    day_to: date
    start: time | None = None
    end: time | None = None
    note: str | None = Field(None, max_length=200)

    @model_validator(mode="after")
    def valid(self) -> "ExceptionIn":
        if self.day_from > self.day_to:
            raise ValueError("day_from after day_to")
        if (self.start is None) != (self.end is None):
            raise ValueError("start and end go together")
        if self.start is not None and self.end is not None and self.start >= self.end:
            raise ValueError("start must be before end")
        return self


class ExceptionOut(ExceptionIn):
    model_config = ConfigDict(extra="ignore")
    id: uuid.UUID


class StaffOut(BaseModel):
    id: uuid.UUID
    name: str
    is_active: bool
    position: int
    product_ids: list[uuid.UUID]
    hours: list[HoursIn]
    exceptions: list[ExceptionOut]


class AppointmentOut(BaseModel):
    id: uuid.UUID
    number: str
    staff_id: uuid.UUID
    product_id: uuid.UUID | None
    service_name: str | None
    customer_name: str | None
    customer_phone: str | None
    note: str | None
    day: date
    start: str
    end: str
    starts_at: datetime
    ends_at: datetime
    status: Status
    created_by: Literal["bot", "manager"]
    conversation_id: uuid.UUID | None
    lead_id: uuid.UUID | None
    customer_id: uuid.UUID | None


class AppointmentIn(Strict):
    staff_id: uuid.UUID
    day: date
    start: time
    product_id: uuid.UUID | None = None
    service_name: str | None = Field(None, max_length=300)
    duration_min: int | None = Field(None, ge=5, le=1440)
    customer_name: str | None = Field(None, max_length=200)
    customer_phone: str | None = Field(None, max_length=32)
    note: str | None = Field(None, max_length=1000)
    customer_id: uuid.UUID | None = None


class AppointmentPatch(Strict):
    staff_id: uuid.UUID | None = None
    day: date | None = None
    start: time | None = None
    status: Status | None = None
    note: str | None = Field(None, max_length=1000)
    customer_name: str | None = Field(None, max_length=200)
    customer_phone: str | None = Field(None, max_length=32)


class SlotOut(BaseModel):
    staff_id: uuid.UUID
    staff_name: str
    day: date
    start: str


def appointment_out(item: Appointment, zone: ZoneInfo) -> AppointmentOut:
    start, end = item.starts_at.astimezone(zone), item.ends_at.astimezone(zone)
    return AppointmentOut(
        id=item.id,
        number=appointment_number(item.id),
        staff_id=item.staff_id,
        product_id=item.product_id,
        service_name=item.service_name,
        customer_name=item.customer_name,
        customer_phone=item.customer_phone,
        note=item.note,
        day=start.date(),
        start=f"{start:%H:%M}",
        end=f"{end:%H:%M}",
        starts_at=start,
        ends_at=end,
        status=item.status,
        created_by=item.created_by,
        conversation_id=item.conversation_id,
        lead_id=item.lead_id,
        customer_id=item.customer_id,
    )


async def staff_out(db: TenantDb, people: list[Staff]) -> list[StaffOut]:
    ids = [p.id for p in people]
    services: dict[uuid.UUID, list[uuid.UUID]] = {i: [] for i in ids}
    hours: dict[uuid.UUID, list[HoursIn]] = {i: [] for i in ids}
    offs: dict[uuid.UUID, list[ExceptionOut]] = {i: [] for i in ids}
    if ids:
        for link in await db.scalars(select(StaffService).where(StaffService.staff_id.in_(ids))):
            services[link.staff_id].append(link.product_id)
        rows = await db.scalars(
            select(StaffHours)
            .where(StaffHours.staff_id.in_(ids))
            .order_by(StaffHours.weekday, StaffHours.start_time)
        )
        for row in rows:
            hours[row.staff_id].append(
                HoursIn(weekday=row.weekday, start=row.start_time, end=row.end_time)
            )
        today = datetime.now(UTC).date() - timedelta(days=1)
        for off in await db.scalars(
            select(StaffException)
            .where(StaffException.staff_id.in_(ids), StaffException.day_to >= today)
            .order_by(StaffException.day_from)
        ):
            offs[off.staff_id].append(
                ExceptionOut(
                    id=off.id,
                    day_from=off.day_from,
                    day_to=off.day_to,
                    start=off.start_time,
                    end=off.end_time,
                    note=off.note,
                )
            )
    return [
        StaffOut(
            id=p.id,
            name=p.name,
            is_active=p.is_active,
            position=p.position,
            product_ids=services[p.id],
            hours=hours[p.id],
            exceptions=offs[p.id],
        )
        for p in people
    ]


async def rules_out(db: TenantDb) -> RulesOut:
    rules, zone = await load_rules(db), await shop_zone(db)
    return RulesOut(timezone=zone.key, **{name: getattr(rules, name) for name in RULE_FIELDS})


@router.get("/settings")
async def get_settings(principal: Member, db: TenantDb) -> RulesOut:
    return await rules_out(db)


@router.put("/settings")
async def put_settings(body: RulesIn, principal: Owner, db: TenantDb) -> RulesOut:
    row = await db.scalar(select(BookingSettings).with_for_update())
    if row is None:
        row = BookingSettings(tenant_id=principal.tenant_id)
        db.add(row)
    for name, value in body.model_dump().items():
        setattr(row, name, value)
    row.updated_at = datetime.now(UTC)
    await db.flush()
    return await rules_out(db)


@router.get("/staff")
async def list_staff(principal: Member, db: TenantDb) -> list[StaffOut]:
    people = list(await db.scalars(select(Staff).order_by(Staff.position, Staff.name, Staff.id)))
    return await staff_out(db, people)


async def save_staff(db: TenantDb, person: Staff, body: StaffIn, tenant_id: uuid.UUID) -> None:
    person.name, person.is_active, person.position = (
        body.name.strip(),
        body.is_active,
        body.position,
    )
    person.updated_at = datetime.now(UTC)
    db.add(person)
    await db.flush()
    known = set(await db.scalars(select(Product.id).where(Product.id.in_(body.product_ids))))
    if set(body.product_ids) - known:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "product_not_found")
    await db.execute(delete(StaffService).where(StaffService.staff_id == person.id))
    await db.execute(delete(StaffHours).where(StaffHours.staff_id == person.id))
    db.add_all(
        StaffService(tenant_id=tenant_id, staff_id=person.id, product_id=product_id)
        for product_id in dict.fromkeys(body.product_ids)
    )
    db.add_all(
        StaffHours(
            tenant_id=tenant_id,
            staff_id=person.id,
            weekday=item.weekday,
            start_time=item.start,
            end_time=item.end,
        )
        for item in body.hours
    )
    await db.flush()


@router.post("/staff", status_code=status.HTTP_201_CREATED)
async def create_staff(body: StaffIn, principal: Owner, db: TenantDb) -> StaffOut:
    person = Staff(tenant_id=principal.tenant_id)
    await save_staff(db, person, body, principal.tenant_id)
    return (await staff_out(db, [person]))[0]


async def get_staff(db: TenantDb, staff_id: uuid.UUID) -> Staff:
    person = await db.get(Staff, staff_id, with_for_update=True)
    if person is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "staff_not_found")
    return person


@router.put("/staff/{staff_id}")
async def update_staff(
    staff_id: uuid.UUID, body: StaffIn, principal: Owner, db: TenantDb
) -> StaffOut:
    person = await get_staff(db, staff_id)
    await save_staff(db, person, body, principal.tenant_id)
    return (await staff_out(db, [person]))[0]


@router.delete("/staff/{staff_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_staff(staff_id: uuid.UUID, principal: Owner, db: TenantDb) -> Response:
    """Мастера с записями не удаляем, а скрываем: записи остаются в истории."""
    person = await get_staff(db, staff_id)
    if await db.scalar(select(exists().where(Appointment.staff_id == staff_id))):
        person.is_active = False
        person.updated_at = datetime.now(UTC)
    else:
        await db.delete(person)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/staff/{staff_id}/exceptions", status_code=status.HTTP_201_CREATED)
async def add_exception(
    staff_id: uuid.UUID, body: ExceptionIn, principal: Owner, db: TenantDb
) -> ExceptionOut:
    await get_staff(db, staff_id)
    row = StaffException(
        tenant_id=principal.tenant_id,
        staff_id=staff_id,
        day_from=body.day_from,
        day_to=body.day_to,
        start_time=body.start,
        end_time=body.end,
        note=body.note,
    )
    db.add(row)
    await db.flush()
    return ExceptionOut(id=row.id, **body.model_dump())


@router.delete("/exceptions/{exception_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_exception(exception_id: uuid.UUID, principal: Owner, db: TenantDb) -> Response:
    row = await db.get(StaffException, exception_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "exception_not_found")
    await db.delete(row)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/appointments")
async def list_appointments(
    principal: Member,
    db: TenantDb,
    first: Annotated[date, Query()],
    last: Annotated[date, Query()],
) -> list[AppointmentOut]:
    if first > last or (last - first).days >= MAX_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "period_invalid")
    zone = await shop_zone(db)
    start = datetime.combine(first, time.min, tzinfo=zone)
    end = datetime.combine(last + timedelta(days=1), time.min, tzinfo=zone)
    rows = await db.scalars(
        select(Appointment)
        .where(Appointment.starts_at < end, Appointment.ends_at > start)
        .order_by(Appointment.starts_at, Appointment.id)
    )
    return [appointment_out(row, zone) for row in rows]


@router.get("/appointments/{appointment_id}")
async def get_appointment(
    appointment_id: uuid.UUID, principal: Member, db: TenantDb
) -> AppointmentOut:
    appointment = await db.get(Appointment, appointment_id)
    if appointment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "appointment_not_found")
    return appointment_out(appointment, await shop_zone(db))


@router.post("/appointments", status_code=status.HTTP_201_CREATED)
async def create_appointment(
    body: AppointmentIn, principal: Member, db: TenantDb
) -> AppointmentOut:
    await get_staff(db, body.staff_id)
    product = await db.get(Product, body.product_id) if body.product_id else None
    if body.product_id and product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "product_not_found")
    if body.customer_id:
        await load_customer(db, body.customer_id)
    rules, zone = await load_rules(db), await shop_zone(db)
    start = datetime.combine(body.day, body.start, tzinfo=zone)
    minutes = body.duration_min or duration_of(product, rules)
    appointment = Appointment(
        id=uuid.uuid4(),
        tenant_id=principal.tenant_id,
        staff_id=body.staff_id,
        product_id=product.id if product else None,
        starts_at=start,
        ends_at=start + timedelta(minutes=minutes),
        status="booked",
        created_by="manager",
        service_name=(product.name if product else None)
        or (body.service_name or "").strip()
        or None,
        customer_name=body.customer_name,
        customer_phone=body.customer_phone,
        note=body.note,
        customer_id=body.customer_id,
    )
    if not await insert_appointment(db, appointment):
        raise HTTPException(status.HTTP_409_CONFLICT, "slot_taken")
    await poke(principal.tenant_id)
    return appointment_out(appointment, zone)


@router.patch("/appointments/{appointment_id}")
async def update_appointment(
    appointment_id: uuid.UUID, body: AppointmentPatch, principal: Member, db: TenantDb
) -> AppointmentOut:
    appointment = await db.get(Appointment, appointment_id, with_for_update=True)
    if appointment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "appointment_not_found")
    rules, zone = await load_rules(db), await shop_zone(db)
    changes = body.model_fields_set
    before, old_status = visit_data(appointment), appointment.status
    old_slot = (appointment.starts_at, appointment.staff_id)
    if changes & {"staff_id", "day", "start"}:
        if body.staff_id:
            await get_staff(db, body.staff_id)
        local = appointment.starts_at.astimezone(zone)
        start = datetime.combine(body.day or local.date(), body.start or local.time(), tzinfo=zone)
        try:
            await move(db, rules, zone, appointment, start, now=None, staff_id=body.staff_id)
        except SlotTakenError as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, "slot_taken") from exc
    for name in changes & {"status", "note", "customer_name", "customer_phone"}:
        value = getattr(body, name)
        if name == "status" and value is None:
            continue
        setattr(appointment, name, value)
    appointment.updated_at = datetime.now(UTC)
    if not await insert_appointment(db, appointment):
        raise HTTPException(status.HTTP_409_CONFLICT, "slot_taken")
    if appointment.status != old_status and appointment.status in VISIT_EVENTS:
        emit(db, VISIT_EVENTS[appointment.status], appointment, before)
    elif (appointment.starts_at, appointment.staff_id) != old_slot and (
        appointment.status in ACTIVE_STATUSES
    ):
        emit(db, "visit.moved", appointment, before)
    await poke(principal.tenant_id)
    return appointment_out(appointment, zone)


@router.get("/slots")
async def list_slots(
    principal: Member,
    db: TenantDb,
    day: Annotated[date, Query()],
    product_id: Annotated[uuid.UUID | None, Query()] = None,
    staff_id: Annotated[uuid.UUID | None, Query()] = None,
) -> list[SlotOut]:
    product = await db.get(Product, product_id) if product_id else None
    rules, zone = await load_rules(db), await shop_zone(db)
    people = await staff_for(db, product.id if product else None)
    if staff_id:
        people = [p for p in people if p.id == staff_id]
    found = await find_slots(
        db,
        rules,
        zone,
        people,
        duration_of(product, rules),
        now=datetime.now(UTC),
        day=day,
        limit=200,
    )
    return [
        SlotOut(
            staff_id=s.staff_id,
            staff_name=s.staff_name,
            day=s.starts_at.astimezone(zone).date(),
            start=f"{s.starts_at.astimezone(zone):%H:%M}",
        )
        for s in found
    ]
