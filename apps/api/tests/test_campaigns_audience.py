import uuid
from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import tenant_session
from app.marketing.audience import AudienceFilter, select_candidates, summarize_candidates
from app.marketing.text import (
    OPT_OUT_FOOTER_KK,
    OPT_OUT_FOOTER_RU,
    render_body,
    render_campaign_message,
)
from tests.channel_helpers import make_channel
from tests.conftest import create_user


async def _seed_customer(
    engine: AsyncEngine,
    tenant_id: uuid.UUID,
    channel_id: uuid.UUID | None,
    *,
    channel: str = "telegram",
    external_id: str | None = None,
    name: str | None = None,
    tags: list[str] | None = None,
    mode: str = "bot",
    sandbox: bool = False,
    opt_out: bool = False,
    customer_msg_at: datetime | None = None,
    bot_only: bool = False,
    has_lead: bool = False,
) -> tuple[uuid.UUID, uuid.UUID]:
    ext = external_id or str(uuid.uuid4())
    async with engine.begin() as conn:
        customer_id = await conn.scalar(
            text(
                "INSERT INTO customers"
                " (tenant_id, channel, external_id, name, tags, marketing_opt_out)"
                " VALUES (:t, :ch, :ext, :name, :tags, :opt)"
                " RETURNING id"
            ),
            {
                "t": tenant_id,
                "ch": channel,
                "ext": ext,
                "name": name,
                "tags": tags or [],
                "opt": opt_out,
            },
        )
        conv_id = await conn.scalar(
            text(
                "INSERT INTO conversations"
                " (tenant_id, customer_id, channel_id, mode, sandbox, last_message_at)"
                " VALUES (:t, :c, :ch, :mode, :sb, :at)"
                " RETURNING id"
            ),
            {
                "t": tenant_id,
                "c": customer_id,
                "ch": channel_id,
                "mode": mode,
                "sb": sandbox,
                "at": customer_msg_at,
            },
        )
        if customer_msg_at is not None:
            role = "bot" if bot_only else "customer"
            await conn.execute(
                text(
                    "INSERT INTO messages (tenant_id, conversation_id, role, content, created_at)"
                    " VALUES (:t, :c, :role, 'привет', :at)"
                ),
                {"t": tenant_id, "c": conv_id, "role": role, "at": customer_msg_at},
            )
        if has_lead:
            await conn.execute(
                text(
                    "INSERT INTO leads (tenant_id, conversation_id, status, total_kzt)"
                    " VALUES (:t, :c, 'done', 15000)"
                ),
                {"t": tenant_id, "c": conv_id},
            )
    assert isinstance(customer_id, uuid.UUID) and isinstance(conv_id, uuid.UUID)
    return customer_id, conv_id


def test_render_body_handles_name_and_missing_name() -> None:
    assert (
        render_body("Здравствуйте, {имя}! У нас свежие пионы.", "Айгерим")
        == "Здравствуйте, Айгерим! У нас свежие пионы."
    )
    assert (
        render_body("Здравствуйте, {имя}! У нас свежие пионы.", None)
        == "Здравствуйте! У нас свежие пионы."
    )
    assert render_body("{имя}, загляните к нам сегодня!", "") == "Загляните к нам сегодня!"
    assert render_body("Для вас, {имя}, новое поступление.", "   ") == "Для вас, новое поступление."
    assert render_body("Привет {Имя}", None) == "Привет"


def test_render_campaign_message_appends_opt_out_footer_by_language() -> None:
    ru = render_campaign_message("Новое поступление!", "Алия", campaign_lang="ru")
    assert ru.endswith(f"\n\n{OPT_OUT_FOOTER_RU}")

    kk = render_campaign_message("Жаңа гүлдер келді!", "Әсем", campaign_lang="kk")
    assert kk.endswith(f"\n\n{OPT_OUT_FOOTER_KK}")

    kk_customer = render_campaign_message(
        "Новые букеты!", "Нурлан", campaign_lang="ru", customer_lang="kk"
    )
    assert kk_customer.endswith(f"\n\n{OPT_OUT_FOOTER_KK}")

    once = render_campaign_message(f"Привет!\n\n{OPT_OUT_FOOTER_RU}", None, campaign_lang="ru")
    assert once.count(OPT_OUT_FOOTER_RU) == 1


def test_audience_filter_rejects_inverted_days() -> None:
    with pytest.raises(ValidationError):
        AudienceFilter(last_contact_min_days=30, last_contact_max_days=7)


async def test_audience_filters_and_exclusions(owner_engine: AsyncEngine) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
    tg = await make_channel(owner_engine, tenant_id, type_="telegram")
    wa = await make_channel(owner_engine, tenant_id, type_="whatsapp")

    vip_recent, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        tg,
        channel="telegram",
        name="Айгерим",
        tags=["VIP", "Опт"],
        customer_msg_at=now - timedelta(days=5),
        has_lead=True,
    )
    old_no_lead, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        tg,
        channel="telegram",
        name="Нурлан",
        tags=["Опт"],
        customer_msg_at=now - timedelta(days=20),
        has_lead=False,
    )
    wa_fresh, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        wa,
        channel="whatsapp",
        name="Динара",
        customer_msg_at=now - timedelta(hours=2),
    )
    # Исключаются из базы: demo:*, песочница и те, кто сам не писал.
    await _seed_customer(
        owner_engine,
        tenant_id,
        tg,
        channel="telegram",
        external_id="demo:0",
        name="Демо",
        customer_msg_at=now - timedelta(hours=1),
    )
    await _seed_customer(
        owner_engine,
        tenant_id,
        tg,
        channel="telegram",
        name="Песочница",
        sandbox=True,
        customer_msg_at=now - timedelta(hours=1),
    )
    await _seed_customer(
        owner_engine,
        tenant_id,
        tg,
        channel="telegram",
        name="Не писал сам",
        customer_msg_at=now - timedelta(hours=1),
        bot_only=True,
    )

    async with tenant_session(tenant_id) as session:
        all_rows = await select_candidates(session, AudienceFilter(), now)
        assert {c.customer_id for c in all_rows} == {vip_recent, old_no_lead, wa_fresh}

        by_tag = await select_candidates(session, AudienceFilter(tags=["VIP"]), now)
        assert [c.customer_id for c in by_tag] == [vip_recent]

        by_channel = await select_candidates(session, AudienceFilter(channels=["whatsapp"]), now)
        assert [c.customer_id for c in by_channel] == [wa_fresh]

        by_days = await select_candidates(
            session, AudienceFilter(last_contact_min_days=3, last_contact_max_days=10), now
        )
        assert [c.customer_id for c in by_days] == [vip_recent]

        with_leads = await select_candidates(session, AudienceFilter(has_leads=True), now)
        assert [c.customer_id for c in with_leads] == [vip_recent]

        without_leads = await select_candidates(session, AudienceFilter(has_leads=False), now)
        assert {c.customer_id for c in without_leads} == {old_no_lead, wa_fresh}


async def test_channel_rules_23h_window_and_skip_reasons(owner_engine: AsyncEngine) -> None:
    tenant_id, _, _ = await create_user(owner_engine)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=UTC)
    tg_active = await make_channel(owner_engine, tenant_id, type_="telegram")
    tg_paused = await make_channel(owner_engine, tenant_id, type_="telegram")
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("UPDATE channels SET paused = true WHERE id = :id"), {"id": tg_paused}
        )
    wa = await make_channel(owner_engine, tenant_id, type_="whatsapp")
    ig = await make_channel(owner_engine, tenant_id, type_="instagram")
    web = await make_channel(owner_engine, tenant_id, type_="web")

    tg_ok, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        tg_active,
        channel="telegram",
        name="Алия",
        customer_msg_at=now - timedelta(days=15),
    )
    wa_ok, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        wa,
        channel="whatsapp",
        name="Мадина",
        customer_msg_at=now - timedelta(hours=22, minutes=59),
    )
    wa_old, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        wa,
        channel="whatsapp",
        customer_msg_at=now - timedelta(hours=23, minutes=1),
    )
    ig_old, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        ig,
        channel="instagram",
        customer_msg_at=now - timedelta(hours=24),
    )
    web_c, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        web,
        channel="web",
        customer_msg_at=now - timedelta(minutes=10),
    )
    paused_c, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        tg_paused,
        channel="telegram",
        customer_msg_at=now - timedelta(minutes=10),
    )
    opted_out_c, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        tg_active,
        channel="telegram",
        opt_out=True,
        customer_msg_at=now - timedelta(minutes=10),
    )
    manager_c, _ = await _seed_customer(
        owner_engine,
        tenant_id,
        tg_active,
        channel="telegram",
        mode="human",
        customer_msg_at=now - timedelta(minutes=10),
    )

    async with tenant_session(tenant_id) as session:
        rows = await select_candidates(session, AudienceFilter(), now)
        by_id = {c.customer_id: c.skip_reason for c in rows}
        preview = summarize_candidates(rows)

    assert by_id[tg_ok] is None
    assert by_id[wa_ok] is None
    assert by_id[wa_old] == "window_24h"
    assert by_id[ig_old] == "window_24h"
    assert by_id[web_c] == "web_channel"
    assert by_id[paused_c] == "channel_paused"
    assert by_id[opted_out_c] == "opt_out"
    assert by_id[manager_c] == "dialog_with_manager"

    assert preview.total_matched == 8
    assert preview.eligible == 2
    assert preview.skipped == 6
    assert preview.skip_reasons == {
        "window_24h": 2,
        "web_channel": 1,
        "channel_paused": 1,
        "opt_out": 1,
        "dialog_with_manager": 1,
    }
    assert preview.by_channel == {"telegram": 1, "whatsapp": 1}
    assert preview.sample_customer_name == "Мадина"
