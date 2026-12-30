import csv
import io
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import get_settings
from app.db.session import get_engine
from tests.conftest import FakeSender, create_user, login


async def _customer(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    *,
    channel: str = "whatsapp",
    external_id: str | None = None,
    name: str | None = None,
    phone: str | None = None,
    lang: str | None = "ru",
    note: str | None = None,
    tags: list[str] | None = None,
) -> uuid.UUID:
    ext = external_id or str(uuid.uuid4())
    async with engine.begin() as conn:
        customer_id = await conn.scalar(
            text(
                "INSERT INTO customers"
                " (tenant_id, channel, external_id, name, phone, lang, note, tags)"
                " VALUES (:t, :ch, :ext, :name, :phone, :lang, :note, :tags)"
                " RETURNING id"
            ),
            {
                "t": tenant_id,
                "ch": channel,
                "ext": ext,
                "name": name,
                "phone": phone,
                "lang": lang,
                "note": note,
                "tags": tags or [],
            },
        )
    assert isinstance(customer_id, uuid.UUID)
    return customer_id


async def _conversation(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    customer_id: uuid.UUID,
    *,
    sandbox: bool = False,
    mode: str = "bot",
    status: str = "open",
    last_message_at: datetime | None = None,
) -> uuid.UUID:
    async with engine.begin() as conn:
        conversation_id = await conn.scalar(
            text(
                "INSERT INTO conversations"
                " (tenant_id, customer_id, mode, status, sandbox, last_message_at)"
                " VALUES (:t, :c, :mode, :status, :sandbox, :last_msg)"
                " RETURNING id"
            ),
            {
                "t": tenant_id,
                "c": customer_id,
                "mode": mode,
                "status": status,
                "sandbox": sandbox,
                "last_msg": last_message_at,
            },
        )
    assert isinstance(conversation_id, uuid.UUID)
    return conversation_id


async def _lead(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    conversation_id: uuid.UUID,
    *,
    status: str = "new",
    total_kzt: int | None = None,
) -> uuid.UUID:
    async with engine.begin() as conn:
        lead_id = await conn.scalar(
            text(
                "INSERT INTO leads (tenant_id, conversation_id, status, total_kzt)"
                " VALUES (:t, :c, :status, :total)"
                " RETURNING id"
            ),
            {"t": tenant_id, "c": conversation_id, "status": status, "total": total_kzt},
        )
    assert isinstance(lead_id, uuid.UUID)
    return lead_id


async def test_list_customers_aggregates_order_and_single_query(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    now = datetime.now(UTC)
    older_id = await _customer(
        owner_engine,
        owner,
        name="Нурлан",
        phone="+77001112233",
        channel="telegram",
        lang="kk",
        tags=["Опт"],
    )
    older_conv = await _conversation(
        owner_engine, owner, older_id, last_message_at=now - timedelta(hours=3)
    )
    await _lead(owner_engine, owner, older_conv, status="done", total_kzt=15000)
    await _lead(owner_engine, owner, older_conv, status="cancelled", total_kzt=90000)

    newer_id = await _customer(
        owner_engine,
        owner,
        name="Айгерим",
        phone="+77015550101",
        channel="whatsapp",
        note="Любит пионы",
        tags=["VIP", "Опт"],
    )
    conv_old = await _conversation(
        owner_engine, owner, newer_id, status="closed", last_message_at=now - timedelta(hours=2)
    )
    conv_latest = await _conversation(
        owner_engine, owner, newer_id, last_message_at=now - timedelta(minutes=10)
    )
    await _lead(owner_engine, owner, conv_old, status="new", total_kzt=12000)
    await _lead(owner_engine, owner, conv_latest, status="in_progress", total_kzt=20000)
    await _lead(owner_engine, owner, conv_latest, status="cancelled", total_kzt=50000)

    statements: list[str] = []
    sync_engine = get_engine().sync_engine

    def record_select(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        if statement.lstrip().upper().startswith(("SELECT", "WITH")):
            statements.append(statement)

    event.listen(sync_engine, "before_cursor_execute", record_select)
    try:
        response = await client.get("/customers")
        first_count = len(statements)
        statements.clear()
        for idx in range(3):
            extra = await _customer(owner_engine, owner, name=f"Клиент {idx}")
            await _conversation(
                owner_engine, owner, extra, last_message_at=now - timedelta(hours=5)
            )
        await client.get("/customers")
    finally:
        event.remove(sync_engine, "before_cursor_execute", record_select)

    assert response.status_code == 200
    assert len(statements) == first_count
    assert sum(1 for sql in statements if "FROM customers" in sql) == 1
    body = response.json()
    assert body["total"] == 2
    assert [item["id"] for item in body["items"]] == [str(newer_id), str(older_id)]

    first, second = body["items"]
    assert first == {
        "id": str(newer_id),
        "name": "Айгерим",
        "phone": "+77015550101",
        "channel": "whatsapp",
        "lang": "ru",
        "tags": ["VIP", "Опт"],
        "note": "Любит пионы",
        "dialogs": 2,
        "last_message_at": first["last_message_at"],
        "last_conversation_id": str(conv_latest),
        "leads_count": 3,
        "leads_total_kzt": 32000,
    }
    assert second["dialogs"] == 1
    assert second["leads_count"] == 2
    assert second["leads_total_kzt"] == 15000


async def test_list_customers_search_tag_and_pagination(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    now = datetime.now(UTC)
    c1 = await _customer(
        owner_engine, owner, name="Айгерим 100%", phone="+77015550101", tags=["Опт"]
    )
    await _conversation(owner_engine, owner, c1, last_message_at=now - timedelta(minutes=5))
    c2 = await _customer(owner_engine, owner, name="Динара", phone="+77075550202", tags=["Розница"])
    await _conversation(owner_engine, owner, c2, last_message_at=now - timedelta(minutes=2))
    c3 = await _customer(owner_engine, owner, name="Ержан", phone="+77023334455", tags=["Опт"])
    await _conversation(owner_engine, owner, c3, last_message_at=now - timedelta(minutes=1))

    assert [
        i["id"] for i in (await client.get("/customers", params={"q": "100%"})).json()["items"]
    ] == [str(c1)]
    assert (await client.get("/customers", params={"q": "_"})).json()["items"] == []
    assert [
        i["id"] for i in (await client.get("/customers", params={"q": "555-02"})).json()["items"]
    ] == [str(c2)]
    assert [
        i["id"] for i in (await client.get("/customers", params={"tag": "Опт"})).json()["items"]
    ] == [
        str(c3),
        str(c1),
    ]

    page1 = (await client.get("/customers", params={"limit": 2, "offset": 0})).json()
    page2 = (await client.get("/customers", params={"limit": 2, "offset": 2})).json()
    assert page1["total"] == 3
    assert [i["id"] for i in page1["items"]] == [str(c3), str(c2)]
    assert page2["total"] == 3
    assert [i["id"] for i in page2["items"]] == [str(c1)]


async def test_sandbox_customers_and_other_shops_are_hidden(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    now = datetime.now(UTC)
    sandbox_only = await _customer(owner_engine, owner, name="Песочница", external_id="sandbox:1")
    sb_conv = await _conversation(
        owner_engine, owner, sandbox_only, sandbox=True, last_message_at=now
    )
    await _lead(owner_engine, owner, sb_conv, total_kzt=5000)

    mixed = await _customer(owner_engine, owner, name="Живой клиент")
    real_conv = await _conversation(
        owner_engine, owner, mixed, sandbox=False, last_message_at=now - timedelta(hours=1)
    )
    extra_sb = await _conversation(owner_engine, owner, mixed, sandbox=True, last_message_at=now)
    await _lead(owner_engine, owner, real_conv, total_kzt=7000)
    await _lead(owner_engine, owner, extra_sb, total_kzt=99000)

    other_tenant, _, _ = await create_user(owner_engine)
    foreign = await _customer(owner_engine, other_tenant, name="Чужой")
    await _conversation(owner_engine, other_tenant, foreign, last_message_at=now)

    listed = (await client.get("/customers")).json()
    assert [i["id"] for i in listed["items"]] == [str(mixed)]
    assert listed["items"][0]["dialogs"] == 1
    assert listed["items"][0]["leads_count"] == 1
    assert listed["items"][0]["leads_total_kzt"] == 7000

    assert (await client.get(f"/customers/{sandbox_only}")).status_code == 404
    assert (
        await client.patch(f"/customers/{sandbox_only}", json={"name": "Хак"})
    ).status_code == 404
    assert (await client.get(f"/customers/{foreign}")).status_code == 404
    assert (await client.patch(f"/customers/{foreign}", json={"name": "Хак"})).status_code == 404


async def test_customer_detail_limits_history_and_omits_messages(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    now = datetime.now(UTC)
    customer_id = await _customer(owner_engine, owner, name="Мадина", phone="+77015550303")
    conv_ids: list[uuid.UUID] = []
    for i in range(25):
        cid = await _conversation(
            owner_engine,
            owner,
            customer_id,
            status="closed" if i < 24 else "open",
            last_message_at=now - timedelta(minutes=25 - i),
        )
        conv_ids.append(cid)
        async with owner_engine.begin() as conn:
            await conn.execute(
                text(
                    "INSERT INTO messages (tenant_id, conversation_id, role, content)"
                    " VALUES (:t, :c, 'customer', 'Секретный текст сообщения')"
                ),
                {"t": owner, "c": cid},
            )
    for i in range(25):
        await _lead(owner_engine, owner, conv_ids[-1], total_kzt=1000 + i)

    response = await client.get(f"/customers/{customer_id}")
    assert response.status_code == 200
    body = response.json()
    assert body["dialogs"] == 25
    assert body["leads_count"] == 25
    assert len(body["conversations"]) == 20
    assert len(body["leads"]) == 20
    assert body["conversations"][0]["id"] == str(conv_ids[-1])
    assert set(body["conversations"][0]) == {
        "id",
        "channel",
        "mode",
        "status",
        "last_message_at",
    }
    assert set(body["leads"][0]) == {"id", "status", "total_kzt", "created_at"}
    assert "Секретный текст сообщения" not in response.text


async def test_manager_can_view_and_patch_customer(
    client: AsyncClient, sender: FakeSender, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    customer_id = await _customer(owner_engine, owner, name="Старое имя")
    await _conversation(owner_engine, owner, customer_id, last_message_at=datetime.now(UTC))

    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)

    listed = await client.get("/customers")
    assert listed.status_code == 200
    assert len(listed.json()["items"]) == 1

    patched = await client.patch(
        f"/customers/{customer_id}",
        json={
            "name": "  Айгерим  ",
            "phone": "8 701 555 01 01",
            "note": "  Постоянный клиент  ",
            "tags": [" Опт ", "опт", "Постоянный"],
        },
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["name"] == "Айгерим"
    assert body["phone"] == "+77015550101"
    assert body["note"] == "Постоянный клиент"
    assert body["tags"] == ["Опт", "Постоянный"]

    bad = await client.patch(f"/customers/{customer_id}", json={"phone": "123"})
    assert (bad.status_code, bad.json()["detail"]) == (422, "phone_invalid")

    cleared = await client.patch(
        f"/customers/{customer_id}", json={"name": "  ", "phone": "", "note": " "}
    )
    assert cleared.status_code == 200
    assert cleared.json()["name"] is None
    assert cleared.json()["phone"] is None
    assert cleared.json()["note"] is None


async def test_customers_require_login_and_respect_demo_read_only(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert (await client.get("/customers")).status_code == 401
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    await client.post("/demo/login")
    listed = await client.get("/customers")
    assert listed.status_code == 200
    customer_id = listed.json()["items"][0]["id"]
    patched = await client.patch(f"/customers/{customer_id}", json={"note": "тест"})
    assert (patched.status_code, patched.json()["detail"]) == (403, "demo_read_only")


async def test_export_customers_csv_is_owner_only_and_defuses_formulas(
    client: AsyncClient, sender: FakeSender, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    now = datetime.now(UTC)
    customer_id = await _customer(
        owner_engine,
        owner,
        name="=HYPERLINK(1)",
        phone="+77001112233",
        channel="web",
        lang="ru",
        note="@SUM(A1); срочно",
        tags=["-опасный", "Опт"],
    )
    conv_id = await _conversation(owner_engine, owner, customer_id, last_message_at=now)
    await _lead(owner_engine, owner, conv_id, status="done", total_kzt=25000)

    sandbox_id = await _customer(owner_engine, owner, name="Песочница", external_id="sandbox:exp")
    await _conversation(owner_engine, owner, sandbox_id, sandbox=True, last_message_at=now)

    other_tenant, _, _ = await create_user(owner_engine)
    foreign_id = await _customer(owner_engine, other_tenant, name="Чужой")
    await _conversation(owner_engine, other_tenant, foreign_id, last_message_at=now)

    answer = await client.get("/customers/export")
    assert answer.status_code == 200
    assert answer.headers["content-type"].startswith("text/csv")
    assert 'filename="customers.csv"' in answer.headers["content-disposition"]
    rows = list(csv.reader(io.StringIO(answer.content.decode("utf-8-sig")), delimiter=";"))
    assert len(rows) == 2
    line = dict(zip(rows[0], rows[1], strict=True))
    assert line["Имя"] == "'=HYPERLINK(1)"
    assert line["Телефон"] == "'+77001112233"
    assert line["Канал"] == "Сайт"
    assert line["Язык"] == "Русский"
    assert line["Метки"] == "'-опасный, Опт"
    assert line["Заметка"] == "'@SUM(A1); срочно"
    assert line["Сумма заявок, ₸"] == "25000"

    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)
    assert (await client.get("/customers/export")).status_code == 403
