import uuid

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from redis.asyncio import Redis
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.automations.base import Deps
from app.core.config import get_settings
from app.db.session import get_engine
from app.routers.automations import get_deps, get_light_deps
from tests.chain_helpers import FakeOutbound, customer_dialog, insert_step
from tests.channel_helpers import make_channel
from tests.conftest import FakeSender, create_user, login


@pytest.fixture
def outbound() -> FakeOutbound:
    return FakeOutbound()


@pytest.fixture
def deps(redis: Redis, outbound: FakeOutbound, app: FastAPI) -> Deps:
    made = Deps(redis, {}, outbound)  # type: ignore[arg-type]
    app.dependency_overrides[get_deps] = lambda: made
    app.dependency_overrides[get_light_deps] = lambda: made
    return made


async def test_chain_list_shows_defaults_and_what_is_missing(
    client: AsyncClient, owner: uuid.UUID
) -> None:
    chains = {c["kind"]: c for c in (await client.get("/chains")).json()}
    assert len(chains) == 9
    assert {k for k, c in chains.items() if c["enabled"]} == {
        "freed_slot",
        "tender_won",
        "question_repeat",
        "slow_lead",
    }
    stock = chains["back_in_stock"]
    assert stock["settings"] == stock["defaults"] and stock["settings"]["mode"] == "approve"
    assert [m["code"] for m in stock["missing"]] == ["catalog_empty", "no_channel"]
    assert [m["code"] for m in chains["freed_slot"]["missing"]] == ["booking_off"]
    assert [m["code"] for m in chains["slow_lead"]["missing"]] == ["no_owner_telegram"]
    assert chains["tender_won"]["missing"] == []
    assert chains["freed_slot"]["stats"] == {"done_30d": 0, "waiting": 0}
    assert chains["after_visit"]["when"] and chains["after_visit"]["then"]


@pytest.mark.usefixtures("owner")
async def test_chain_list_does_not_repeat_queries(client: AsyncClient) -> None:
    seen: list[str] = []

    def record(_c: object, _cur: object, sql: str, params: object, *_: object) -> None:
        if "set_config" not in sql:
            seen.append(f"{sql} {params}")

    engine = get_engine().sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        assert (await client.get("/chains")).status_code == 200
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert seen and len(seen) == len(set(seen))


async def test_owner_changes_settings_and_manager_cannot(
    client: AsyncClient, sender: FakeSender, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    saved = await client.put(
        "/chains/back_in_stock", json={"enabled": True, "settings": {"mode": "auto"}}
    )
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["enabled"] and body["settings"]["mode"] == "auto"
    assert body["settings"]["text"] == body["defaults"]["text"]

    kept = await client.put(
        "/chains/back_in_stock", json={"settings": {"text": "  Снова есть «{товар}»!  "}}
    )
    assert kept.json()["settings"] == {"mode": "auto", "text": "Снова есть «{товар}»!"}
    assert kept.json()["enabled"] is True
    off = await client.put("/chains/freed_slot", json={"enabled": False})
    assert off.json()["enabled"] is False

    bad = await client.put("/chains/slow_lead", json={"settings": {"minutes": 1}})
    assert bad.status_code == 422 and bad.json()["detail"] == "settings_invalid"
    assert (await client.put("/chains/nope", json={"enabled": True})).status_code == 422
    assert (await client.put("/chains/slow_lead", json={"other": 1})).status_code == 422

    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)
    assert (await client.get("/chains")).status_code == 200
    denied = await client.put("/chains/back_in_stock", json={"enabled": False})
    assert denied.status_code == 403


async def test_steps_list_filters_and_shows_customer_and_link(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    post_id = uuid.uuid4()
    task = await insert_step(owner_engine, owner, link_type="post", link_id=post_id)
    await insert_step(
        owner_engine,
        owner,
        "after_purchase",
        "review",
        status="done",
        customer_id=customer_id,
        conversation_id=conversation_id,
        message="Спасибо за покупку!",
    )
    listed = (await client.get("/chains/steps")).json()
    assert listed["total"] == 2
    waiting = (await client.get("/chains/steps", params={"status": "needs_owner"})).json()
    assert [i["id"] for i in waiting["items"]] == [str(task)]
    item = waiting["items"][0]
    assert item["title"] == "Освободилось окно" and item["customer"] is None
    assert item["link"] == {"type": "post", "id": str(post_id), "href": f"/posts?id={post_id}"}
    review = (await client.get("/chains/steps", params={"chain": "after_purchase"})).json()
    assert review["items"][0]["customer"] == {"id": str(customer_id), "name": "Айгерим"}
    assert review["items"][0]["title"] == "Просьба об отзыве"
    assert review["items"][0]["message"] == "Спасибо за покупку!"
    paged = await client.get("/chains/steps", params={"limit": 1, "offset": 1})
    assert len(paged.json()["items"]) == 1
    chains = {c["kind"]: c for c in (await client.get("/chains")).json()}
    assert chains["freed_slot"]["stats"]["waiting"] == 1
    assert chains["after_purchase"]["stats"]["done_30d"] == 0


async def test_approve_task_and_dismiss(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, deps: Deps
) -> None:
    task = await insert_step(owner_engine, owner)
    other = await insert_step(owner_engine, owner, "tender_won")
    done = await client.post(f"/chains/steps/{task}/approve")
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "done" and done.json()["done_at"]
    assert (await client.post(f"/chains/steps/{task}/approve")).status_code == 409
    assert (await client.post(f"/chains/steps/{task}/dismiss")).status_code == 409
    dismissed = await client.post(f"/chains/steps/{other}/dismiss")
    assert dismissed.json()["status"] == "dismissed"
    assert (await client.post(f"/chains/steps/{uuid.uuid4()}/approve")).status_code == 404


async def test_approve_message_sends_edited_text_once(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    outbound: FakeOutbound,
) -> None:
    customer_id, conversation_id = await customer_dialog(owner_engine, owner)
    step_id = await insert_step(
        owner_engine,
        owner,
        "after_purchase",
        "review",
        customer_id=customer_id,
        conversation_id=conversation_id,
        message="Как вам букет?",
    )
    sent = await client.post(
        f"/chains/steps/{step_id}/approve", json={"text": "Как вам букет? Будем рады отзыву"}
    )
    assert sent.status_code == 200, sent.text
    assert sent.json()["status"] == "done"
    assert [text_ for _, _, text_ in outbound.sent] == ["Как вам букет? Будем рады отзыву"]
    async with owner_engine.connect() as conn:
        trace = await conn.scalar(
            text("SELECT trace FROM messages WHERE conversation_id = :c AND role = 'bot'"),
            {"c": conversation_id},
        )
    assert trace["steps"][0]["chain"] == "after_purchase"


async def test_window_closed_keeps_step_for_owner(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    deps: Deps,
    outbound: FakeOutbound,
) -> None:
    customer_id, conversation_id = await customer_dialog(
        owner_engine, owner, hours_ago=30, channel="whatsapp"
    )
    step_id = await insert_step(
        owner_engine,
        owner,
        "no_show",
        "offer",
        customer_id=customer_id,
        conversation_id=conversation_id,
        message="Подобрать другое время?",
    )
    held = await client.post(f"/chains/steps/{step_id}/approve")
    assert held.status_code == 200
    assert (held.json()["status"], held.json()["reason"]) == ("needs_owner", "окно закрыто")
    assert outbound.sent == []
    async with owner_engine.begin() as conn:
        await conn.execute(text("UPDATE tenants SET bot_paused = true WHERE id = :t"), {"t": owner})
    paused = await client.post(f"/chains/steps/{step_id}/approve")
    assert paused.status_code == 409 and paused.json()["detail"] == "bot_paused"


async def test_demo_shop_reads_chains_only(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    assert (await client.post("/demo/login")).status_code == 200
    assert len((await client.get("/chains")).json()) == 9
    changed = await client.put("/chains/back_in_stock", json={"enabled": True})
    assert changed.status_code == 403 and changed.json()["detail"] == "demo_read_only"


async def test_product_waits_api(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await make_channel(owner_engine, owner)
    product = (await client.post("/products", json={"name": "Пионы", "stock": 0})).json()
    customer_id, _ = await customer_dialog(owner_engine, owner)
    created = await client.post(
        f"/products/{product['id']}/waits", json={"customer_id": str(customer_id)}
    )
    assert created.status_code == 201, created.text
    wait = created.json()
    assert wait["customer"]["name"] == "Айгерим" and wait["status"] == "active"
    again = await client.post(
        f"/products/{product['id']}/waits", json={"customer_id": str(customer_id)}
    )
    assert again.status_code == 409
    missing = await client.post(
        f"/products/{product['id']}/waits", json={"customer_id": str(uuid.uuid4())}
    )
    assert missing.status_code == 404
    listed = (await client.get("/products", params={"q": "Пионы"})).json()
    assert listed["waiting"] == {product["id"]: 1}
    assert len((await client.get(f"/products/{product['id']}/waits")).json()) == 1
    assert (await client.delete(f"/products/waits/{wait['id']}")).status_code == 204
    listed = (await client.get("/products", params={"q": "Пионы"})).json()
    assert listed["waiting"] == {}
    statuses = [w["status"] for w in (await client.get(f"/products/{product['id']}/waits")).json()]
    assert statuses == ["cancelled"]
    renewed = await client.post(
        f"/products/{product['id']}/waits", json={"customer_id": str(customer_id)}
    )
    assert renewed.status_code == 201
