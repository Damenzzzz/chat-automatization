import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.booking_helpers import make_staff
from tests.conftest import create_user
from tests.test_customers import _conversation, _customer, _lead


async def _visit(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    staff_id: uuid.UUID,
    *,
    customer_id: uuid.UUID | None = None,
    conversation_id: uuid.UUID | None = None,
    lead_id: uuid.UUID | None = None,
) -> uuid.UUID:
    start = datetime.now(UTC) + timedelta(days=1)
    async with engine.begin() as conn:
        visit_id = await conn.scalar(
            text(
                "INSERT INTO appointments (tenant_id, staff_id, customer_id, conversation_id,"
                " lead_id, starts_at, ends_at, service_name)"
                " VALUES (:t, :s, :c, :conv, :l, :a, :b, 'Стрижка') RETURNING id"
            ),
            {
                "t": tenant_id,
                "s": staff_id,
                "c": customer_id,
                "conv": conversation_id,
                "l": lead_id,
                "a": start,
                "b": start + timedelta(hours=1),
            },
        )
    assert isinstance(visit_id, uuid.UUID)
    return visit_id


async def _linked(engine: AsyncEngine, tenant_id: uuid.UUID) -> dict[str, uuid.UUID]:
    customer = await _customer(engine, tenant_id, name="Айгерим")
    conv = await _conversation(engine, tenant_id, customer)
    lead = await _lead(engine, tenant_id, conv, total_kzt=5000)
    staff = await make_staff(engine, tenant_id, "Дана")
    visit = await _visit(
        engine, tenant_id, staff, customer_id=customer, conversation_id=conv, lead_id=lead
    )
    return {"customer": customer, "conv": conv, "lead": lead, "visit": visit}


async def test_lead_carries_customer_and_visit(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    ids = await _linked(owner_engine, owner)

    one = await client.get(f"/leads/{ids['lead']}")
    assert one.status_code == 200
    assert one.json()["customer_id"] == str(ids["customer"])
    assert one.json()["appointment_id"] == str(ids["visit"])
    assert one.json()["conversation_id"] == str(ids["conv"])

    listed = (await client.get("/leads")).json()["items"][0]
    assert listed["customer_id"] == str(ids["customer"])
    assert listed["appointment_id"] == str(ids["visit"])

    patched = await client.patch(f"/leads/{ids['lead']}", json={"note": "позвонить"})
    assert patched.json()["appointment_id"] == str(ids["visit"])
    assert patched.json()["customer_id"] == str(ids["customer"])

    export = await client.get("/leads/export")
    assert export.status_code == 200


async def test_sandbox_lead_has_no_customer_card(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    ids = await _linked(owner_engine, owner)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE conversations SET sandbox = true WHERE id = :id"), {"id": ids["conv"]}
        )

    assert (await client.get(f"/customers/{ids['customer']}")).status_code == 404
    one = (await client.get(f"/leads/{ids['lead']}")).json()
    listed = (await client.get("/leads")).json()["items"][0]
    assert (one["customer_id"], listed["customer_id"]) == (None, None)


async def test_missing_records_answer_404(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    other, _, _ = await create_user(owner_engine)
    ids = await _linked(owner_engine, other)
    missing = uuid.uuid4()

    for path in (f"/leads/{ids['lead']}", f"/leads/{missing}"):
        response = await client.get(path)
        assert response.status_code == 404
        assert response.json()["detail"] == "lead_not_found"
    for path in (f"/booking/appointments/{ids['visit']}", f"/booking/appointments/{missing}"):
        response = await client.get(path)
        assert response.status_code == 404
        assert response.json()["detail"] == "appointment_not_found"


async def test_appointment_and_dialog_link_back(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    ids = await _linked(owner_engine, owner)

    visit = await client.get(f"/booking/appointments/{ids['visit']}")
    assert visit.status_code == 200
    body = visit.json()
    assert body["customer_id"] == str(ids["customer"])
    assert body["lead_id"] == str(ids["lead"])
    assert body["conversation_id"] == str(ids["conv"])

    dialog = (await client.get(f"/conversations/{ids['conv']}")).json()
    assert dialog["appointments"] == [
        {
            "id": str(ids["visit"]),
            "starts_at": dialog["appointments"][0]["starts_at"],
            "service_name": "Стрижка",
            "staff_name": "Дана",
            "status": "booked",
            "lead_id": str(ids["lead"]),
        }
    ]
    assert dialog["leads"][0]["appointment_id"] == str(ids["visit"])
    assert dialog["leads"][0]["customer_id"] == str(ids["customer"])


async def test_product_by_id_hides_removed(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    async with owner_engine.begin() as conn:
        active = await conn.scalar(
            text(
                "INSERT INTO products (tenant_id, name, price, stock)"
                " VALUES (:t, 'Пионы', 1500, 3) RETURNING id"
            ),
            {"t": owner},
        )
        removed = await conn.scalar(
            text(
                "INSERT INTO products (tenant_id, name, is_active)"
                " VALUES (:t, 'Розы', false) RETURNING id"
            ),
            {"t": owner},
        )

    found = await client.get(f"/products/{active}")
    assert found.status_code == 200
    assert found.json()["name"] == "Пионы"
    assert found.json()["price"] == 1500
    gone = await client.get(f"/products/{removed}")
    assert gone.status_code == 404
    assert gone.json()["detail"] == "product_not_found"
    assert (await client.get("/products/export")).status_code == 200


async def test_manager_books_visit_for_customer(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    customer = await _customer(owner_engine, owner, name="Айгерим")
    await _conversation(owner_engine, owner, customer)
    staff = await make_staff(owner_engine, owner, "Дана")
    day = (datetime.now(UTC) + timedelta(days=3)).date().isoformat()
    body = {"staff_id": str(staff), "day": day, "start": "12:00", "customer_id": str(customer)}

    created = await client.post("/booking/appointments", json=body)
    assert created.status_code == 201, created.text
    assert created.json()["customer_id"] == str(customer)
    feed = (await client.get(f"/customers/{customer}/timeline")).json()
    assert feed["items"][0]["id"] == created.json()["id"]

    other, _, _ = await create_user(owner_engine)
    foreign = await _customer(owner_engine, other, name="Чужой")
    await _conversation(owner_engine, other, foreign)
    stolen = await client.post(
        "/booking/appointments", json={**body, "start": "15:00", "customer_id": str(foreign)}
    )
    assert stolen.status_code == 404
    assert stolen.json()["detail"] == "customer_not_found"
