import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.channels.registry import get_adapters
from app.core.config import get_settings
from app.llm import get_llm
from app.llm.fake import FakeLLM
from app.marketing.sender import SEND_CAMPAIGN
from app.marketing.text import OPT_OUT_FOOTER_RU
from tests.channel_helpers import RecordingAdapter, make_channel
from tests.conftest import FakeSender, RecordingQueue, create_user, login


async def _add_customer(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    channel_id: uuid.UUID,
    *,
    channel: str = "telegram",
    name: str | None = "Айгерим",
    tags: list[str] | None = None,
    msg_at: datetime | None = None,
    opt_out: bool = False,
) -> tuple[uuid.UUID, uuid.UUID]:
    at = msg_at or datetime.now(UTC) - timedelta(hours=1)
    async with engine.begin() as conn:
        cid = await conn.scalar(
            text(
                "INSERT INTO customers"
                " (tenant_id, channel, external_id, name, tags, marketing_opt_out)"
                " VALUES (:t, :ch, :ext, :name, :tags, :opt) RETURNING id"
            ),
            {
                "t": tenant_id,
                "ch": channel,
                "ext": str(uuid.uuid4()),
                "name": name,
                "tags": tags or [],
                "opt": opt_out,
            },
        )
        conv_id = await conn.scalar(
            text(
                "INSERT INTO conversations"
                " (tenant_id, customer_id, channel_id, last_message_at)"
                " VALUES (:t, :c, :ch, :at) RETURNING id"
            ),
            {"t": tenant_id, "c": cid, "ch": channel_id, "at": at},
        )
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                " VALUES (:t, :conv, 'customer', 'привет', :at)"
            ),
            {"t": tenant_id, "conv": conv_id, "at": at},
        )
    assert isinstance(cid, uuid.UUID) and isinstance(conv_id, uuid.UUID)
    return cid, conv_id


async def test_campaign_lifecycle_confirmation_and_cancel(
    client: AsyncClient,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
    queue: RecordingQueue,
) -> None:
    tg = await make_channel(owner_engine, owner, type_="telegram")
    web = await make_channel(owner_engine, owner, type_="web")
    await _add_customer(owner_engine, owner, tg, channel="telegram", name="Алия", tags=["VIP"])
    await _add_customer(owner_engine, owner, web, channel="web", name="Тимур", tags=["VIP"])

    preview = await client.post("/campaigns/preview", json={"tags": ["VIP"]})
    assert preview.status_code == 200
    pdata = preview.json()
    assert pdata["total_matched"] == 2
    assert pdata["eligible"] == 1
    assert pdata["skipped"] == 1
    assert pdata["skip_reasons"] == {"web_channel": 1}

    created = await client.post(
        "/campaigns",
        json={
            "name": "Весенний привоз",
            "body": "Здравствуйте, {имя}! Свежие пионы.",
            "lang": "ru",
            "audience_filter": {"tags": ["VIP"]},
        },
    )
    assert created.status_code == 201
    campaign_id = created.json()["id"]

    updated = await client.patch(f"/campaigns/{campaign_id}", json={"name": "Весенние пионы"})
    assert updated.status_code == 200
    assert updated.json()["name"] == "Весенние пионы"

    # Без подтверждения или с неверным числом получателей отправка не идёт.
    no_confirm = await client.post(
        f"/campaigns/{campaign_id}/send", json={"confirm": False, "expected_recipients": 1}
    )
    assert (no_confirm.status_code, no_confirm.json()["detail"]) == (
        422,
        "campaign_confirm_required",
    )
    wrong_count = await client.post(
        f"/campaigns/{campaign_id}/send", json={"confirm": True, "expected_recipients": 2}
    )
    assert (wrong_count.status_code, wrong_count.json()["detail"]) == (
        409,
        "campaign_audience_changed",
    )

    launched = await client.post(
        f"/campaigns/{campaign_id}/send", json={"confirm": True, "expected_recipients": 1}
    )
    assert launched.status_code == 200
    assert launched.json()["status"] in ("sending", "scheduled")
    assert queue.jobs[-1] == (SEND_CAMPAIGN, (str(owner), campaign_id))

    # Черновик больше редактировать нельзя.
    cant_edit = await client.patch(f"/campaigns/{campaign_id}", json={"name": "Другое"})
    assert (cant_edit.status_code, cant_edit.json()["detail"]) == (409, "campaign_not_editable")

    cancelled = await client.post(f"/campaigns/{campaign_id}/cancel")
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"
    assert cancelled.json()["stats"]["skip_reasons"]["cancelled"] == 1


async def test_campaign_permissions_and_rls(
    client: AsyncClient,
    sender: FakeSender,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
) -> None:
    created = await client.post(
        "/campaigns",
        json={"name": "Акция", "body": "Новое поступление.", "lang": "ru"},
    )
    assert created.status_code == 201
    campaign_id = created.json()["id"]

    # Менеджер может смотреть и предпросматривать, но не создавать/отправлять.
    _, _, manager_phone = await create_user(owner_engine, role="manager", tenant_id=owner)
    await login(client, sender, manager_phone)
    assert (await client.get("/campaigns")).status_code == 200
    assert (await client.get(f"/campaigns/{campaign_id}")).status_code == 200
    assert (await client.post("/campaigns/preview", json={})).status_code == 200
    assert (await client.post("/campaigns", json={"name": "X", "body": "Y"})).status_code == 403
    assert (
        await client.post(
            f"/campaigns/{campaign_id}/send", json={"confirm": True, "expected_recipients": 0}
        )
    ).status_code == 403
    assert (await client.post(f"/campaigns/{campaign_id}/cancel")).status_code == 403
    assert (await client.post("/campaigns/test-send", json={"body": "Тест"})).status_code == 403

    # Другой магазин не видит чужую кампанию.
    _, _, other_phone = await create_user(owner_engine, role="owner", tenant_name="Чужой")
    await login(client, sender, other_phone)
    assert (await client.get("/campaigns")).json()["items"] == []
    assert (await client.get(f"/campaigns/{campaign_id}")).status_code == 404
    assert (
        await client.post(
            f"/campaigns/{campaign_id}/send", json={"confirm": True, "expected_recipients": 0}
        )
    ).status_code == 404


async def test_test_send_uses_send_owner_message(
    client: AsyncClient,
    app: FastAPI,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
) -> None:
    adapter = RecordingAdapter()
    app.dependency_overrides[get_adapters] = lambda: {"telegram": adapter}
    try:
        missing = await client.post("/campaigns/test-send", json={"body": "Привет, {имя}!"})
        assert (missing.status_code, missing.json()["detail"]) == (
            409,
            "owner_telegram_not_linked",
        )

        await make_channel(owner_engine, owner, type_="telegram")
        async with owner_engine.begin() as conn:
            await conn.execute(
                text(
                    "UPDATE users SET telegram_chat_id = '999', name = 'Ислам' WHERE tenant_id = :t"
                ),
                {"t": owner},
            )

        ok = await client.post(
            "/campaigns/test-send", json={"body": "Привет, {имя}!", "lang": "ru"}
        )
        assert ok.status_code == 200
        assert ok.json() == {"sent": 1}
        assert len(adapter.sent) == 1
        assert adapter.sent[0][0] == "999"
        assert "Привет, Ислам!" in adapter.sent[0][1].text
        assert OPT_OUT_FOOTER_RU in adapter.sent[0][1].text
    finally:
        app.dependency_overrides.pop(get_adapters, None)


async def test_suggest_text_endpoint_handles_no_llm_and_price_check(
    client: AsyncClient,
    app: FastAPI,
    owner: uuid.UUID,
    owner_engine: AsyncEngine,
) -> None:
    # Без LLM ручка отдаёт 503, но обычные ручки рассылок работают.
    no_llm = await client.post(
        "/campaigns/suggest-text", json={"occasion": "Новое поступление", "lang": "ru"}
    )
    assert (no_llm.status_code, no_llm.json()["detail"]) == (503, "llm_unavailable")

    async with owner_engine.begin() as conn:
        pid = await conn.scalar(
            text(
                "INSERT INTO products (tenant_id, name, price)"
                " VALUES (:t, 'Букет пионов', 32000) RETURNING id"
            ),
            {"t": owner},
        )
    assert isinstance(pid, uuid.UUID)

    fake_llm = FakeLLM(
        [
            "Здравствуйте, {имя}! Свежий «Букет пионов» за 32 000 ₸ уже в магазине.",
            "Здравствуйте! Букет пионов за 19 000 ₸!",
        ]
    )
    app.dependency_overrides[get_llm] = lambda: fake_llm
    try:
        good = await client.post(
            "/campaigns/suggest-text",
            json={"occasion": "Свежий привоз", "product_ids": [str(pid)], "lang": "ru"},
        )
        assert good.status_code == 200
        assert "32 000 ₸" in good.json()["text"]

        bad = await client.post(
            "/campaigns/suggest-text",
            json={"occasion": "Свежий привоз", "product_ids": [str(pid)], "lang": "ru"},
        )
        assert (bad.status_code, bad.json()["detail"]) == (422, "campaign_text_invalid")
    finally:
        app.dependency_overrides[get_llm] = lambda: None


async def test_campaign_stats_counts_replies_leads_and_opt_outs(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    sent_at = datetime.now(UTC) - timedelta(days=2)
    tg = await make_channel(owner_engine, owner, type_="telegram")
    c_replied, conv_replied = await _add_customer(
        owner_engine, owner, tg, name="Айгерим", msg_at=sent_at - timedelta(hours=5)
    )
    c_stopped, conv_stopped = await _add_customer(
        owner_engine, owner, tg, name="Нурлан", msg_at=sent_at - timedelta(hours=5)
    )
    c_late, conv_late = await _add_customer(
        owner_engine, owner, tg, name="Ержан", msg_at=sent_at - timedelta(days=5)
    )
    c_skipped, conv_skipped = await _add_customer(
        owner_engine, owner, tg, name="Динара", msg_at=sent_at - timedelta(hours=5)
    )

    async with owner_engine.begin() as conn:
        campaign_id = await conn.scalar(
            text(
                "INSERT INTO campaigns (tenant_id, name, body, status, sent_at)"
                " VALUES (:t, 'Итоги', 'Текст', 'done', :at) RETURNING id"
            ),
            {"t": owner, "at": sent_at},
        )
        for cid, conv_id, st, reason, s_at in [
            (c_replied, conv_replied, "sent", None, sent_at),
            (c_stopped, conv_stopped, "sent", None, sent_at),
            (c_late, conv_late, "sent", None, sent_at - timedelta(days=5)),
            (c_skipped, conv_skipped, "skipped", "window_24h", sent_at),
        ]:
            await conn.execute(
                text(
                    "INSERT INTO campaign_recipients"
                    " (tenant_id, campaign_id, customer_id, conversation_id, channel_id,"
                    "  channel, status, reason, sent_at)"
                    " VALUES (:t, :cmp, :c, :conv, :ch, 'telegram', :st, :reason, :at)"
                ),
                {
                    "t": owner,
                    "cmp": campaign_id,
                    "c": cid,
                    "conv": conv_id,
                    "ch": tg,
                    "st": st,
                    "reason": reason,
                    "at": s_at,
                },
            )
        # c_replied ответила через 2 часа и оставила заявку; отменённая заявка не считается.
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                " VALUES (:t, :conv, 'customer', 'Хочу заказать', :at)"
            ),
            {"t": owner, "conv": conv_replied, "at": sent_at + timedelta(hours=2)},
        )
        await conn.execute(
            text(
                "INSERT INTO leads (tenant_id, conversation_id, status, total_kzt, created_at)"
                " VALUES (:t, :conv, 'done', 32000, :at),"
                "        (:t, :conv, 'cancelled', 99000, :at)"
            ),
            {"t": owner, "conv": conv_replied, "at": sent_at + timedelta(hours=3)},
        )
        # c_stopped написал только СТОП (не считается ответом, считается отказом).
        await conn.execute(
            text(
                "INSERT INTO messages"
                " (tenant_id, conversation_id, role, content, trace, created_at)"
                " VALUES (:t, :conv, 'customer', 'СТОП',"
                " '{\"campaign_opt_out\": true}'::jsonb, :at)"
            ),
            {"t": owner, "conv": conv_stopped, "at": sent_at + timedelta(hours=1)},
        )
        await conn.execute(
            text(
                "UPDATE customers SET marketing_opt_out = true, marketing_opt_out_at = :at"
                " WHERE id = :c"
            ),
            {"c": c_stopped, "at": sent_at + timedelta(hours=1)},
        )
        # c_late ответил через 4 дня (вне окна 3 дней).
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                " VALUES (:t, :conv, 'customer', 'Поздний ответ', :at)"
            ),
            {"t": owner, "conv": conv_late, "at": sent_at - timedelta(days=1)},
        )

    detail = await client.get(f"/campaigns/{campaign_id}")
    assert detail.status_code == 200
    stats = detail.json()["stats"]
    assert stats["sent"] == 3
    assert stats["skipped"] == 1
    assert stats["skip_reasons"] == {"window_24h": 1}
    assert stats["replied_3d"] == 1
    assert stats["leads_3d"] == 1
    assert stats["leads_3d_total_kzt"] == 32000
    assert stats["opted_out"] == 1


async def test_demo_allows_preview_but_blocks_create(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "demo_enabled", True)
    await client.post("/demo/login")
    assert (await client.post("/campaigns/preview", json={})).status_code == 200
    res = await client.post("/campaigns", json={"name": "Демо", "body": "Текст"})
    assert (res.status_code, res.json()["detail"]) == (403, "demo_read_only")


async def test_large_audience_is_launched_in_one_go(
    client: AsyncClient, owner: uuid.UUID, owner_engine: AsyncEngine, queue: RecordingQueue
) -> None:
    channel_id = await make_channel(owner_engine, owner, type_="telegram")
    total = 6000
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO customers (tenant_id, channel, external_id)"
                " SELECT :t, 'telegram', 'bulk-' || g FROM generate_series(1, :n) g"
            ),
            {"t": owner, "n": total},
        )
        await conn.execute(
            text(
                "INSERT INTO conversations (tenant_id, customer_id, channel_id, last_message_at)"
                " SELECT :t, id, :ch, now() FROM customers"
                " WHERE tenant_id = :t AND external_id LIKE 'bulk-%'"
            ),
            {"t": owner, "ch": channel_id},
        )
        await conn.execute(
            text(
                "INSERT INTO messages (tenant_id, conversation_id, role, content)"
                " SELECT :t, id, 'customer', 'привет' FROM conversations WHERE tenant_id = :t"
            ),
            {"t": owner},
        )

    created = await client.post(
        "/campaigns", json={"name": "Всем", "body": "Новинки", "lang": "ru", "audience_filter": {}}
    )
    assert created.status_code == 201, created.text
    launched = await client.post(
        f"/campaigns/{created.json()['id']}/send",
        json={"confirm": True, "expected_recipients": total},
    )
    assert launched.status_code == 200, launched.text
    async with owner_engine.connect() as conn:
        saved = await conn.scalar(
            text("SELECT count(*) FROM campaign_recipients WHERE tenant_id = :t"), {"t": owner}
        )
    assert saved == total
