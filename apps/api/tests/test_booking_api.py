import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import FakeSender, create_user, login

WEEK = [{"weekday": d, "start": "10:00", "end": "19:00"} for d in range(7)]


def future_day(days: int = 2) -> str:
    return (datetime.now(UTC) + timedelta(days=days)).date().isoformat()


async def make_service(client: AsyncClient, name: str = "Стрижка", minutes: int = 45) -> str:
    created = await client.post(
        "/products", json={"name": name, "price": 8000, "duration_min": minutes}
    )
    assert created.status_code == 201, created.text
    assert created.json()["duration_min"] == minutes
    return str(created.json()["id"])


async def test_settings_and_staff(client: AsyncClient, owner: uuid.UUID) -> None:
    rules = (await client.get("/booking/settings")).json()
    assert rules["enabled"] is False and rules["timezone"] == "Asia/Almaty"
    saved = await client.put(
        "/booking/settings", json={"enabled": True, "step_min": 15, "auto_confirm": False}
    )
    assert saved.json()["step_min"] == 15 and saved.json()["enabled"]

    service = await make_service(client)
    created = await client.post(
        "/booking/staff",
        json={
            "name": " Айгуль ",
            "product_ids": [service],
            "hours": [
                {"weekday": 0, "start": "14:00", "end": "18:00"},
                {"weekday": 0, "start": "10:00", "end": "13:00"},
            ],
        },
    )
    assert created.status_code == 201, created.text
    staff = created.json()
    assert staff["name"] == "Айгуль" and staff["product_ids"] == [service]
    assert [h["start"] for h in staff["hours"]] == ["10:00:00", "14:00:00"]

    bad = await client.post(
        "/booking/staff",
        json={"name": "Х", "hours": [{"weekday": 0, "start": "18:00", "end": "10:00"}]},
    )
    assert bad.status_code == 422

    day = future_day()
    off = await client.post(
        f"/booking/staff/{staff['id']}/exceptions",
        json={"day_from": day, "day_to": day, "note": "отпуск"},
    )
    assert off.status_code == 201
    listed = (await client.get("/booking/staff")).json()
    assert listed[0]["exceptions"][0]["note"] == "отпуск"
    assert (await client.delete(f"/booking/exceptions/{off.json()['id']}")).status_code == 204

    updated = await client.put(
        f"/booking/staff/{staff['id']}", json={"name": "Айгуль", "hours": WEEK}
    )
    assert len(updated.json()["hours"]) == 7 and updated.json()["product_ids"] == []


async def test_manual_appointments_move_cancel_and_mark(
    client: AsyncClient, owner: uuid.UUID
) -> None:
    service = await make_service(client)
    staff = (await client.post("/booking/staff", json={"name": "Айгуль", "hours": WEEK})).json()
    day = future_day()
    body = {
        "staff_id": staff["id"],
        "product_id": service,
        "day": day,
        "start": "12:00",
        "customer_name": "Алия",
    }
    created = await client.post("/booking/appointments", json=body)
    assert created.status_code == 201, created.text
    item = created.json()
    assert (item["start"], item["end"], item["status"]) == ("12:00", "12:45", "booked")
    assert item["service_name"] == "Стрижка" and item["created_by"] == "manager"

    clash = await client.post("/booking/appointments", json={**body, "start": "12:30"})
    assert clash.status_code == 409 and clash.json()["detail"] == "slot_taken"
    # Менеджер может записать и вне рабочих часов.
    late = await client.post("/booking/appointments", json={**body, "start": "21:00"})
    assert late.status_code == 201

    moved = await client.patch(f"/booking/appointments/{item['id']}", json={"start": "20:45"})
    assert moved.status_code == 409
    moved = await client.patch(f"/booking/appointments/{item['id']}", json={"start": "15:00"})
    assert moved.json()["start"] == "15:00" and moved.json()["end"] == "15:45"

    cancelled = await client.patch(
        f"/booking/appointments/{late.json()['id']}", json={"status": "cancelled"}
    )
    assert cancelled.json()["status"] == "cancelled"
    reuse = await client.post("/booking/appointments", json={**body, "start": "21:00"})
    assert reuse.status_code == 201
    back = await client.patch(
        f"/booking/appointments/{late.json()['id']}", json={"status": "booked"}
    )
    assert back.status_code == 409

    came = await client.patch(f"/booking/appointments/{item['id']}", json={"status": "done"})
    assert came.json()["status"] == "done"
    listed = (await client.get("/booking/appointments", params={"first": day, "last": day})).json()
    assert [a["start"] for a in listed] == ["15:00", "21:00", "21:00"]
    too_long = await client.get(
        "/booking/appointments", params={"first": day, "last": future_day(60)}
    )
    assert too_long.status_code == 422


async def test_slots_and_roles(
    client: AsyncClient, sender: FakeSender, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    service = await make_service(client, minutes=60)
    await client.put("/booking/settings", json={"enabled": True, "step_min": 60})
    await client.post("/booking/staff", json={"name": "Айгуль", "hours": WEEK})
    slots = await client.get("/booking/slots", params={"day": future_day(), "product_id": service})
    assert [s["start"] for s in slots.json()][:2] == ["10:00", "11:00"]
    assert slots.json()[-1]["start"] == "18:00"

    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)
    assert (await client.get("/booking/staff")).status_code == 200
    assert (await client.put("/booking/settings", json={"enabled": False})).status_code == 403
    assert (await client.post("/booking/staff", json={"name": "Х"})).status_code == 403
