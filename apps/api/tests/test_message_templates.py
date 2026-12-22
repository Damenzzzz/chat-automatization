import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.channels.outbound import Outbound
from app.channels.registry import get_adapters
from app.channels.types import ChannelConfig, TemplateMessage
from app.channels.whatsapp import (
    OPT_OUT_BUTTONS,
    OPT_OUT_PAYLOAD,
    WhatsAppAdapter,
    marketing_stops,
    template_status_updates,
)
from app.marketing.optout import is_opt_out_command
from app.marketing.sender import SenderDeps, process_campaign
from app.marketing.templates import (
    create_payload,
    meta_body,
    render_template_text,
    template_message,
    template_problems,
)
from app.models import MessageTemplate
from tests.channel_helpers import RecordingAdapter, make_channel
from tests.conftest import FakeSender, RecordingQueue, create_user, login
from tests.test_channels_whatsapp import CONFIG, CREDENTIALS, adapter_for, graph_error, signed

DAY = datetime(2026, 12, 22, 7, 0, tzinfo=UTC)  # 12:00 в Алматы


def _template(**overrides: Any) -> MessageTemplate:
    values: dict[str, Any] = {
        "tenant_id": uuid.uuid4(),
        "channel_id": uuid.uuid4(),
        "title": "Новогодняя",
        "name": "satushy_abc",
        "lang": "ru",
        "category": "MARKETING",
        "body": "Здравствуйте, {имя}! Привезли ёлочные букеты.",
        "status": "approved",
    }
    values.update(overrides)
    return MessageTemplate(**values)


class GraphRecorder:
    def __init__(self, responses: dict[str, httpx.Response] | None = None) -> None:
        self.requests: list[httpx.Request] = []
        self.responses = responses or {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        for suffix, response in self.responses.items():
            if request.url.path.endswith(suffix):
                return response
        return httpx.Response(200, json={"messages": [{"id": "wamid.OUT"}]})

    def bodies(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.requests if r.method == "POST"]


def test_template_rules_follow_meta_limits() -> None:
    assert template_problems("Здравствуйте, {имя}! Скидки на розы.") == []
    assert template_problems("  ") == ["template_body_empty"]
    assert template_problems("{имя}, у нас новинки") == ["template_variable_at_edge"]
    assert template_problems("Новинки для вас, {имя}") == ["template_variable_at_edge"]
    assert "template_variables_adjacent" in template_problems("Привет, {имя} {имя}! Скидки.")
    assert template_problems("Цена {цена} сегодня.") == ["template_unknown_variable"]
    assert template_problems("Привет {{1}} друзья.") == ["template_unknown_variable"]
    assert template_problems("а" * 1025) == ["template_body_too_long"]


def test_meta_payload_numbers_variables_and_adds_opt_out_button() -> None:
    text_, count = meta_body("Привет, {имя}! {Имя}, ждём вас.")
    assert (text_, count) == ("Привет, {{1}}! {{2}}, ждём вас.", 2)

    payload = create_payload(_template(lang="kk", body="Сәлем, {имя}! Жаңа гүлдер келді."))
    assert payload["language"] == "kk" and payload["category"] == "MARKETING"
    body, buttons = payload["components"]
    assert body == {
        "type": "BODY",
        "text": "Сәлем, {{1}}! Жаңа гүлдер келді.",
        "example": {"body_text": [["Айгерим"]]},
    }
    assert buttons["buttons"] == [{"type": "QUICK_REPLY", "text": OPT_OUT_BUTTONS["kk"]}]

    utility = create_payload(_template(category="UTILITY", body="Заказ готов к выдаче."))
    assert utility["components"] == [{"type": "BODY", "text": "Заказ готов к выдаче."}]


def test_template_message_fills_name_or_neutral_word() -> None:
    template = _template()
    with_name = template_message(template, "  Алия  ")
    assert with_name.params == ["Алия"]
    assert with_name.opt_out_payload == OPT_OUT_PAYLOAD
    assert template_message(template, None).params == ["друзья"]
    assert render_template_text(template, None).startswith("Здравствуйте, друзья!")


def test_opt_out_buttons_are_stop_commands() -> None:
    assert all(is_opt_out_command(label) for label in OPT_OUT_BUTTONS.values())


def test_template_button_tap_becomes_opt_out() -> None:
    adapter = WhatsAppAdapter()

    def tap(text_: str, payload: str) -> dict[str, Any]:
        message = {
            "from": "77001234567",
            "id": f"wamid.{uuid.uuid4().hex}",
            "timestamp": "1766390400",
            "type": "button",
            "button": {"text": text_, "payload": payload},
        }
        value = {"metadata": {"phone_number_id": CREDENTIALS["phone_number_id"]}}
        change = {"field": "messages", "value": {**value, "messages": [message]}}
        return {"entry": [{"changes": [change]}]}

    assert adapter.parse(CONFIG, tap("Отписаться", OPT_OUT_PAYLOAD))[0].text == "Отписаться"
    assert adapter.parse(CONFIG, tap("Stop promotions", OPT_OUT_PAYLOAD))[0].text == "стоп"
    assert adapter.parse(CONFIG, tap("Да", "other"))[0].text == "Да"


def test_webhook_payload_helpers() -> None:
    payload = {
        "entry": [
            {
                "changes": [
                    {
                        "field": "message_template_status_update",
                        "value": {"event": "APPROVED", "message_template_id": 42},
                    },
                    {
                        "field": "user_preferences",
                        "value": {
                            "user_preferences": [
                                {
                                    "wa_id": "7700",
                                    "category": "marketing_messages",
                                    "value": "stop",
                                },
                                {
                                    "wa_id": "7701",
                                    "category": "marketing_messages",
                                    "value": "resume",
                                },
                            ]
                        },
                    },
                ]
            }
        ]
    }
    assert template_status_updates(payload) == [{"event": "APPROVED", "message_template_id": 42}]
    assert marketing_stops(payload) == ["7700"]


async def test_send_template_payload() -> None:
    graph = GraphRecorder()
    adapter = adapter_for(graph)
    message = TemplateMessage(
        name="satushy_abc", lang="ru", params=["Алия"], opt_out_payload=OPT_OUT_PAYLOAD
    )
    await adapter.send_template(CONFIG, "77001234567", message)

    assert graph.requests[0].url.path.endswith(f"/{CREDENTIALS['phone_number_id']}/messages")
    assert graph.bodies()[0] == {
        "messaging_product": "whatsapp",
        "recipient_type": "individual",
        "to": "77001234567",
        "type": "template",
        "template": {
            "name": "satushy_abc",
            "language": {"code": "ru"},
            "components": [
                {"type": "body", "parameters": [{"type": "text", "text": "Алия"}]},
                {
                    "type": "button",
                    "sub_type": "quick_reply",
                    "index": "0",
                    "parameters": [{"type": "payload", "payload": OPT_OUT_PAYLOAD}],
                },
            ],
        },
    }


async def _whatsapp_channel(engine: AsyncEngine, tenant_id: uuid.UUID) -> uuid.UUID:
    return await make_channel(
        engine, tenant_id, type_="whatsapp", secret="verify", credentials=CREDENTIALS
    )


async def test_template_lifecycle_submit_webhook_refresh(
    app: FastAPI, client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await _whatsapp_channel(owner_engine, owner)
    telegram_id = await make_channel(owner_engine, owner, type_="telegram")
    graph = GraphRecorder(
        {
            "/message_templates": httpx.Response(
                200, json={"id": "9001", "status": "PENDING", "category": "MARKETING"}
            ),
            "/9001": httpx.Response(
                200, json={"id": "9001", "status": "REJECTED", "rejected_reason": "PROMOTIONAL"}
            ),
        }
    )
    app.dependency_overrides[get_adapters] = lambda: {"whatsapp": adapter_for(graph)}

    form = {"channel_id": str(channel_id), "title": "Ёлки", "body": "Привет, {имя}! Ёлки."}
    bad = await client.post("/templates", json={**form, "body": "{имя}, привет"})
    assert (bad.status_code, bad.json()["detail"]) == (422, "template_variable_at_edge")
    not_wa = await client.post("/templates", json={**form, "channel_id": str(telegram_id)})
    assert not_wa.json()["detail"] == "template_channel_not_whatsapp"

    created = await client.post("/templates", json=form)
    assert created.status_code == 201
    template = created.json()
    assert template["status"] == "draft" and template["name"].startswith("satushy_")

    submitted = await client.post(f"/templates/{template['id']}/submit")
    assert submitted.status_code == 200
    assert submitted.json()["status"] == "pending"
    create_request = graph.requests[-1]
    assert create_request.url.path.endswith(f"/{CREDENTIALS['waba_id']}/message_templates")
    assert json.loads(create_request.content)["name"] == template["name"]

    body = json.dumps(
        {
            "object": "whatsapp_business_account",
            "entry": [
                {
                    "id": CREDENTIALS["waba_id"],
                    "changes": [
                        {
                            "field": "message_template_status_update",
                            "value": {
                                "event": "APPROVED",
                                "message_template_id": 9001,
                                "message_template_name": template["name"],
                                "message_template_language": "ru",
                                "reason": "NONE",
                            },
                        }
                    ],
                }
            ],
        }
    ).encode()
    hook = await client.post(
        f"/webhooks/whatsapp/{channel_id}",
        content=body,
        headers={"X-Hub-Signature-256": signed(body)},
    )
    assert hook.status_code == 200
    listed = (await client.get("/templates")).json()
    assert [(t["id"], t["status"]) for t in listed] == [(template["id"], "approved")]

    locked = await client.patch(f"/templates/{template['id']}", json={"body": "Другое тут."})
    assert (locked.status_code, locked.json()["detail"]) == (409, "template_not_editable")

    refreshed = await client.post(f"/templates/{template['id']}/refresh")
    assert refreshed.json()["status"] == "rejected"
    assert refreshed.json()["rejection_reason"] == "PROMOTIONAL"


async def test_meta_error_is_shown_and_template_stays_draft(
    app: FastAPI, client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    channel_id = await _whatsapp_channel(owner_engine, owner)
    graph = GraphRecorder({"/message_templates": graph_error(100, "Invalid parameter")})
    app.dependency_overrides[get_adapters] = lambda: {"whatsapp": adapter_for(graph)}
    created = await client.post(
        "/templates",
        json={"channel_id": str(channel_id), "title": "Т", "body": "Скидки на розы."},
    )
    result = (await client.post(f"/templates/{created.json()['id']}/submit")).json()
    assert result["status"] == "draft"
    assert result["submitted"] is False
    assert result["rejection_reason"] == "Meta не приняла шаблон: Invalid parameter"


async def test_manager_sees_templates_but_cannot_change(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, sender: FakeSender
) -> None:
    channel_id = await _whatsapp_channel(owner_engine, owner)
    _, _, phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, phone)
    assert (await client.get("/templates")).status_code == 200
    denied = await client.post(
        "/templates", json={"channel_id": str(channel_id), "title": "Т", "body": "Розы."}
    )
    assert denied.status_code == 403


async def test_user_preferences_stop_sets_opt_out(
    app: FastAPI, client: AsyncClient, owner_engine: AsyncEngine
) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    channel_id = await _whatsapp_channel(owner_engine, tenant_id)
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO customers (tenant_id, channel, external_id)"
                " VALUES (:t, 'whatsapp', '77005556677')"
            ),
            {"t": tenant_id},
        )
    body = json.dumps(
        {
            "entry": [
                {
                    "changes": [
                        {
                            "field": "user_preferences",
                            "value": {
                                "user_preferences": [
                                    {
                                        "wa_id": "77005556677",
                                        "category": "marketing_messages",
                                        "value": "stop",
                                    }
                                ]
                            },
                        }
                    ]
                }
            ]
        }
    ).encode()
    response = await client.post(
        f"/webhooks/whatsapp/{channel_id}",
        content=body,
        headers={"X-Hub-Signature-256": signed(body)},
    )
    assert response.status_code == 200
    async with owner_engine.connect() as conn:
        opted = await conn.scalar(
            text("SELECT marketing_opt_out FROM customers WHERE external_id = '77005556677'")
        )
    assert opted is True


async def _customer(
    engine: AsyncEngine, tenant_id: uuid.UUID, channel_id: uuid.UUID, ext: str, at: datetime
) -> uuid.UUID:
    async with engine.begin() as conn:
        cid = await conn.scalar(
            text(
                "INSERT INTO customers (tenant_id, channel, external_id, name)"
                " VALUES (:t, 'whatsapp', :ext, 'Алия') RETURNING id"
            ),
            {"t": tenant_id, "ext": ext},
        )
        conv = await conn.scalar(
            text(
                "INSERT INTO conversations (tenant_id, customer_id, channel_id, last_message_at)"
                " VALUES (:t, :c, :ch, :at) RETURNING id"
            ),
            {"t": tenant_id, "c": cid, "ch": channel_id, "at": at},
        )
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                " VALUES (:t, :conv, 'customer', 'привет', :at)"
            ),
            {"t": tenant_id, "conv": conv, "at": at},
        )
    assert isinstance(cid, uuid.UUID)
    return cid


async def _add_template(
    engine: AsyncEngine, tenant_id: uuid.UUID, channel_id: uuid.UUID, status: str
) -> uuid.UUID:
    async with engine.begin() as conn:
        template_id = await conn.scalar(
            text(
                "INSERT INTO message_templates"
                " (tenant_id, channel_id, title, name, lang, category, body, status, meta_id)"
                " VALUES (:t, :ch, 'Ёлки', 'satushy_tpl', 'ru', 'MARKETING',"
                " 'Здравствуйте, {имя}! Привезли ёлки.', :st, '9001') RETURNING id"
            ),
            {"t": tenant_id, "ch": channel_id, "st": status},
        )
    assert isinstance(template_id, uuid.UUID)
    return template_id


async def test_preview_and_launch_use_template_outside_window(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, queue: RecordingQueue
) -> None:
    channel_id = await _whatsapp_channel(owner_engine, owner)
    now = datetime.now(UTC)
    await _customer(owner_engine, owner, channel_id, "7701", now - timedelta(days=3))
    await _customer(owner_engine, owner, channel_id, "7702", now - timedelta(hours=1))
    pending_id = await _add_template(owner_engine, owner, channel_id, "pending")

    plain = (await client.post("/campaigns/preview", json={"channels": ["whatsapp"]})).json()
    assert (plain["eligible"], plain["skip_reasons"]) == (1, {"window_24h": 1})
    assert (plain["via_template"], plain["template_reachable"]) == (0, 1)

    not_ready = (
        await client.post(
            f"/campaigns/preview?template_id={pending_id}", json={"channels": ["whatsapp"]}
        )
    ).json()
    assert not_ready["eligible"] == 1

    campaign = await client.post(
        "/campaigns",
        json={
            "name": "Ёлки",
            "body": "Привет, {имя}! Ёлки.",
            "audience_filter": {"channels": ["whatsapp"]},
            "template_id": str(pending_id),
        },
    )
    campaign_id = campaign.json()["id"]
    assert campaign.json()["template"]["status"] == "pending"
    blocked = await client.post(
        f"/campaigns/{campaign_id}/send", json={"confirm": True, "expected_recipients": 1}
    )
    assert (blocked.status_code, blocked.json()["detail"]) == (
        409,
        "campaign_template_not_approved",
    )

    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE message_templates SET status = 'approved' WHERE id = :id"),
            {"id": pending_id},
        )
    ready = (
        await client.post(
            f"/campaigns/preview?template_id={pending_id}", json={"channels": ["whatsapp"]}
        )
    ).json()
    assert (ready["eligible"], ready["skipped"], ready["via_template"]) == (2, 0, 1)
    launched = await client.post(
        f"/campaigns/{campaign_id}/send", json={"confirm": True, "expected_recipients": 2}
    )
    assert launched.status_code == 200


class TemplateRecorder(RecordingAdapter):
    type = "whatsapp"

    def __init__(self, error: Exception | None = None) -> None:
        super().__init__()
        self.error = error
        self.templates: list[tuple[str, TemplateMessage]] = []

    async def send_template(
        self, channel: ChannelConfig, customer_external_id: str, message: TemplateMessage
    ) -> None:
        if self.error is not None:
            raise self.error
        self.templates.append((customer_external_id, message))


async def _campaign_with_template(
    engine: AsyncEngine, now: datetime
) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    tenant_id, _, _ = await create_user(engine)
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE tenants SET timezone = 'Asia/Almaty' WHERE id = :t"), {"t": tenant_id}
        )
    channel_id = await _whatsapp_channel(engine, tenant_id)
    template_id = await _add_template(engine, tenant_id, channel_id, "approved")
    old = await _customer(engine, tenant_id, channel_id, "7701", now - timedelta(days=3))
    fresh = await _customer(engine, tenant_id, channel_id, "7702", now - timedelta(hours=1))
    async with engine.begin() as conn:
        campaign_id = await conn.scalar(
            text(
                "INSERT INTO campaigns (tenant_id, name, body, status, template_id)"
                " VALUES (:t, 'Ёлки', 'Привет, {имя}! Ёлки.', 'sending', :tpl) RETURNING id"
            ),
            {"t": tenant_id, "tpl": template_id},
        )
        for cid in (old, fresh):
            await conn.execute(
                text(
                    "INSERT INTO campaign_recipients"
                    " (tenant_id, campaign_id, customer_id, channel_id, channel, status)"
                    " VALUES (:t, :c, :cust, :ch, 'whatsapp', 'pending')"
                ),
                {"t": tenant_id, "c": campaign_id, "cust": cid, "ch": channel_id},
            )
    assert isinstance(campaign_id, uuid.UUID)
    return tenant_id, campaign_id, template_id


async def _recipients(engine: AsyncEngine, campaign_id: uuid.UUID) -> set[tuple[str, Any, Any]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT c.external_id, r.status, r.via, r.reason FROM campaign_recipients r"
                " JOIN customers c ON c.id = r.customer_id WHERE r.campaign_id = :id"
            ),
            {"id": campaign_id},
        )
    return {(row.external_id, row.status, row.via or row.reason) for row in rows}


async def test_sender_uses_template_outside_window_once(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    tenant_id, campaign_id, _ = await _campaign_with_template(owner_engine, DAY)
    adapter = TemplateRecorder()
    deps = SenderDeps(
        redis=redis,
        outbound=Outbound({"whatsapp": adapter}),
        queue=RecordingQueue(),
        delay_seconds=0,
        now=lambda: DAY,
    )

    assert await process_campaign(tenant_id, campaign_id, deps) == "done"
    assert await process_campaign(tenant_id, campaign_id, deps) == "stopped"

    assert [(ext, m.name, m.params) for ext, m in adapter.templates] == [
        ("7701", "satushy_tpl", ["Алия"])
    ]
    assert [ext for ext, _ in adapter.sent] == ["7702"]
    assert await _recipients(owner_engine, campaign_id) == {
        ("7701", "sent", "template"),
        ("7702", "sent", "text"),
    }
    async with owner_engine.connect() as conn:
        stored = await conn.scalar(
            text(
                "SELECT content FROM messages WHERE role = 'bot' AND tenant_id = :t"
                " AND content LIKE '%ёлки%' ORDER BY created_at LIMIT 1"
            ),
            {"t": tenant_id},
        )
    assert stored is not None and "[Отписаться]" in stored


async def test_paused_template_marks_recipient_and_template(
    owner_engine: AsyncEngine, redis: Any
) -> None:
    from app.channels.whatsapp import GraphApiError

    tenant_id, campaign_id, template_id = await _campaign_with_template(owner_engine, DAY)
    adapter = TemplateRecorder(GraphApiError(132015, "Template is paused"))
    deps = SenderDeps(
        redis=redis,
        outbound=Outbound({"whatsapp": adapter}),
        queue=RecordingQueue(),
        delay_seconds=0,
        now=lambda: DAY,
    )

    assert await process_campaign(tenant_id, campaign_id, deps) == "done"
    assert await _recipients(owner_engine, campaign_id) == {
        ("7701", "failed", "template"),
        ("7702", "sent", "text"),
    }
    async with owner_engine.connect() as conn:
        reason = await conn.scalar(
            text(
                "SELECT reason FROM campaign_recipients WHERE campaign_id = :id"
                " AND status = 'failed'"
            ),
            {"id": campaign_id},
        )
        status = await conn.scalar(
            text("SELECT status FROM message_templates WHERE id = :id"), {"id": template_id}
        )
    assert reason == "template_unavailable"
    assert status == "paused"
