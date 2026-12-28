import json
import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import get_engine
from tests.booking_helpers import make_staff
from tests.conftest import create_user
from tests.test_customers import _conversation, _customer, _lead

SECRET = "Секретный текст покупателя"


async def _run(engine: AsyncEngine, sql: str, **params: object) -> uuid.UUID | None:
    async with engine.begin() as conn:
        result = await conn.execute(text(sql), params)
        value = result.scalar() if result.returns_rows else None
    return value if isinstance(value, uuid.UUID) else None


async def _at(engine: AsyncEngine, table: str, row_id: uuid.UUID, moment: datetime) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(f"UPDATE {table} SET created_at = :m WHERE id = :id"),  # noqa: S608
            {"m": moment, "id": row_id},
        )


async def _history(engine: AsyncEngine, tenant_id: uuid.UUID) -> dict[str, uuid.UUID]:
    now = datetime.now(UTC)
    customer = await _customer(engine, tenant_id, name="Айгерим", channel="telegram")
    conv = await _conversation(engine, tenant_id, customer, mode="human")
    await _at(engine, "conversations", conv, now - timedelta(days=5))
    handoff = await _run(
        engine,
        "INSERT INTO messages (tenant_id, conversation_id, role, content, trace, created_at)"
        " VALUES (:t, :c, 'customer', :body, CAST(:trace AS jsonb), :at) RETURNING id",
        t=tenant_id,
        c=conv,
        body=SECRET,
        trace=json.dumps({"bot_handoff": "handoff"}),
        at=now - timedelta(days=4),
    )
    await _run(
        engine,
        "INSERT INTO messages (tenant_id, conversation_id, role, content)"
        " VALUES (:t, :c, 'customer', :body)",
        t=tenant_id,
        c=conv,
        body=SECRET,
    )
    lead = await _lead(engine, tenant_id, conv, status="done", total_kzt=25000)
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE leads SET items = CAST(:items AS jsonb), created_at = :at WHERE id = :id"),
            {
                "items": json.dumps([{"name": "Пионы", "qty": 5}, {"name": "Открытка", "qty": 1}]),
                "at": now - timedelta(days=3),
                "id": lead,
            },
        )
    staff = await make_staff(engine, tenant_id, "Дана")
    visit = await _run(
        engine,
        "INSERT INTO appointments (tenant_id, staff_id, customer_id, lead_id, starts_at,"
        " ends_at, status, service_name)"
        " VALUES (:t, :s, :c, :l, :a, :b, 'booked', 'Маникюр') RETURNING id",
        t=tenant_id,
        s=staff,
        c=customer,
        l=lead,
        a=now + timedelta(days=2),
        b=now + timedelta(days=2, hours=1),
    )
    campaign = await _run(
        engine,
        "INSERT INTO campaigns (tenant_id, name, body, status, sent_at)"
        " VALUES (:t, 'Скидки к 8 марта', :body, 'done', :at) RETURNING id",
        t=tenant_id,
        body=SECRET,
        at=now - timedelta(days=2),
    )
    recipient = await _run(
        engine,
        "INSERT INTO campaign_recipients (tenant_id, campaign_id, customer_id, channel,"
        " status, sent_at) VALUES (:t, :cmp, :c, 'telegram', 'sent', :at) RETURNING id",
        t=tenant_id,
        cmp=campaign,
        c=customer,
        at=now - timedelta(days=2),
    )
    queued = await _run(
        engine,
        "INSERT INTO campaigns (tenant_id, name, body, status)"
        " VALUES (:t, 'Ещё не ушла', :body, 'sending') RETURNING id",
        t=tenant_id,
        body=SECRET,
    )
    await _run(
        engine,
        "INSERT INTO campaign_recipients (tenant_id, campaign_id, customer_id, status)"
        " VALUES (:t, :cmp, :c, 'pending')",
        t=tenant_id,
        cmp=queued,
        c=customer,
    )
    followup = await _run(
        engine,
        "INSERT INTO followups (tenant_id, conversation_id, text, status, sent_at)"
        " VALUES (:t, :c, :body, 'sent', :at) RETURNING id",
        t=tenant_id,
        c=conv,
        body=SECRET,
        at=now - timedelta(days=1),
    )
    sandbox = await _conversation(engine, tenant_id, customer, sandbox=True)
    await _lead(engine, tenant_id, sandbox, total_kzt=99000)
    assert handoff and visit and campaign and recipient and followup
    return {
        "customer": customer,
        "conv": conv,
        "handoff": handoff,
        "lead": lead,
        "visit": visit,
        "campaign": campaign,
        "recipient": recipient,
        "followup": followup,
    }


async def test_timeline_merges_records_newest_first(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    ids = await _history(owner_engine, owner)
    statements: list[str] = []
    sync_engine = get_engine().sync_engine

    def record(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        statements.append(statement)

    event.listen(sync_engine, "before_cursor_execute", record)
    try:
        response = await client.get(f"/customers/{ids['customer']}/timeline")
    finally:
        event.remove(sync_engine, "before_cursor_execute", record)

    assert response.status_code == 200
    assert sum(1 for sql in statements if "UNION ALL" in sql) == 1
    assert SECRET not in response.text
    body = response.json()
    assert body["next_before"] is None
    kinds = [item["kind"] for item in body["items"]]
    assert kinds == ["visit", "followup", "campaign", "lead", "handoff", "dialog"]
    visit, followup, campaign, lead, handoff, dialog = body["items"]
    assert visit == {
        "id": str(ids["visit"]),
        "kind": "visit",
        "at": visit["at"],
        "title": "Маникюр",
        "detail": "Дана",
        "status": "booked",
        "amount_kzt": None,
        "href": f"/schedule?id={ids['visit']}",
    }
    assert lead["title"] == f"Заявка №{str(ids['lead'])[:8]}"
    assert lead["detail"] == "Пионы и ещё 1"
    assert lead["amount_kzt"] == 25000
    assert lead["status"] == "done"
    assert lead["href"] == f"/leads?id={ids['lead']}"
    assert campaign["id"] == str(ids["recipient"])
    assert campaign["title"] == "Скидки к 8 марта"
    assert campaign["detail"] == "Рассылка в Telegram"
    assert campaign["href"] == f"/marketing?id={ids['campaign']}"
    assert followup["status"] == "sent"
    assert followup["href"] == f"/dialogs?id={ids['conv']}"
    assert handoff["title"] == "Бот передал менеджеру"
    assert handoff["id"] == str(ids["handoff"])
    assert dialog["title"] == "Начат диалог"
    assert dialog["detail"] == "Telegram"
    assert dialog["href"] == f"/dialogs?id={ids['conv']}"


async def test_timeline_pages_by_time_without_losing_ties(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    customer = await _customer(owner_engine, owner, name="Ержан")
    conv = await _conversation(owner_engine, owner, customer)
    moment = datetime.now(UTC) - timedelta(hours=1)
    leads = [await _lead(owner_engine, owner, conv, total_kzt=1000 + i) for i in range(5)]
    for lead in leads:
        await _at(owner_engine, "leads", lead, moment)

    seen: list[str] = []
    before: str | None = None
    for _ in range(10):
        params: dict[str, str | int] = {"limit": 2}
        if before:
            params["before"] = before
        page = (await client.get(f"/customers/{customer}/timeline", params=params)).json()
        seen.extend(item["id"] for item in page["items"])
        before = page["next_before"]
        if before is None:
            break

    assert len(seen) == len(set(seen)) == 6
    assert set(map(str, leads)) | {str(conv)} == set(seen)


async def test_timeline_hides_sandbox_and_foreign_customers(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    sandbox_only = await _customer(owner_engine, owner, name="Проба")
    await _conversation(owner_engine, owner, sandbox_only, sandbox=True)
    other, _, _ = await create_user(owner_engine)
    foreign = await _customer(owner_engine, other, name="Чужой")
    await _conversation(owner_engine, other, foreign)

    assert (await client.get(f"/customers/{sandbox_only}/timeline")).status_code == 404
    assert (await client.get(f"/customers/{foreign}/timeline")).status_code == 404
    bad = await client.get(f"/customers/{foreign}/timeline", params={"before": "вчера"})
    assert bad.status_code == 404


async def test_timeline_rejects_broken_cursor(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    customer = await _customer(owner_engine, owner, name="Ержан")
    await _conversation(owner_engine, owner, customer)
    response = await client.get(f"/customers/{customer}/timeline", params={"before": "вчера"})
    assert response.status_code == 422
    assert response.json()["detail"] == "cursor_invalid"


async def test_customer_detail_shows_last_and_next_visit(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    ids = await _history(owner_engine, owner)
    staff = await make_staff(owner_engine, owner, "Алия")
    now = datetime.now(UTC)
    past = await _run(
        owner_engine,
        "INSERT INTO appointments (tenant_id, staff_id, conversation_id, starts_at, ends_at,"
        " status, service_name) VALUES (:t, :s, :c, :a, :b, 'done', 'Стрижка') RETURNING id",
        t=owner,
        s=staff,
        c=ids["conv"],
        a=now - timedelta(days=10),
        b=now - timedelta(days=10) + timedelta(hours=1),
    )
    body = (await client.get(f"/customers/{ids['customer']}")).json()
    assert body["last_visit"]["id"] == str(past)
    assert body["last_visit"]["staff_name"] == "Алия"
    assert body["next_visit"]["id"] == str(ids["visit"])
    assert body["next_visit"]["service_name"] == "Маникюр"
