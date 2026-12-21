"""admin summary, attention, db info and audit functions

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-22
"""

from collections.abc import Sequence

from alembic import op
from sqlalchemy import make_url

from app.core.config import get_settings

revision: str = "0027"
down_revision: str | None = "0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SATUSHY = "5a705e00-0000-4000-8000-000000000001"
DEMO = "7e1a1700-0000-4000-8000-00000000a001"
GATE = f"current_setting('app.tenant_id', true) = '{SATUSHY}'"
EXCLUDED = f"('{SATUSHY}'::uuid, '{DEMO}'::uuid)"

SIGNATURES = (
    "admin_summary_totals(timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)",
    "admin_summary_daily(timestamptz, timestamptz, text)",
    "admin_attention_tenants(integer)",
    "admin_db_info()",
    "admin_audit_log(integer, uuid)",
)


def upgrade() -> None:
    role = make_url(get_settings().database_url).username or ""
    role = '"' + role.replace('"', '""') + '"'

    op.execute(
        f"""
        CREATE FUNCTION admin_summary_totals(
            cur_start timestamptz,
            cur_end timestamptz,
            prev_start timestamptz,
            prev_end timestamptz,
            active_since timestamptz
        )
        RETURNS TABLE (
            tenants_total bigint,
            tenants_active bigint,
            tenants_onboarding bigint,
            tenants_suspended bigint,
            tenants_new_cur bigint,
            tenants_new_prev bigint,
            tenants_active_7d bigint,
            topups_kzt_cur bigint,
            topups_kzt_prev bigint,
            charged_kzt_cur bigint,
            charged_kzt_prev bigint,
            cost_usd_cur numeric,
            cost_usd_prev numeric,
            dialogs_cur bigint,
            dialogs_prev bigint,
            bot_replies_cur bigint,
            bot_replies_prev bigint,
            leads_cur bigint,
            leads_prev bigint
        )
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT
                t_stats.total,
                t_stats.active,
                t_stats.onboarding,
                t_stats.suspended,
                t_stats.new_cur,
                t_stats.new_prev,
                d7.active_7d,
                l_stats.topups_kzt_cur,
                l_stats.topups_kzt_prev,
                l_stats.charged_kzt_cur,
                l_stats.charged_kzt_prev,
                m_stats.cost_usd_cur,
                m_stats.cost_usd_prev,
                m_stats.dialogs_cur,
                m_stats.dialogs_prev,
                m_stats.bot_replies_cur,
                m_stats.bot_replies_prev,
                ld_stats.leads_cur,
                ld_stats.leads_prev
            FROM (SELECT 1) gate
            CROSS JOIN LATERAL (
                SELECT
                    count(*) AS total,
                    count(*) FILTER (WHERE t.status = 'active') AS active,
                    count(*) FILTER (WHERE t.status = 'onboarding') AS onboarding,
                    count(*) FILTER (WHERE t.status = 'suspended') AS suspended,
                    count(*) FILTER (WHERE t.created_at >= cur_start AND t.created_at < cur_end) AS new_cur,
                    count(*) FILTER (WHERE t.created_at >= prev_start AND t.created_at < prev_end) AS new_prev
                FROM public.tenants t
                WHERE t.id NOT IN {EXCLUDED}
            ) t_stats
            CROSS JOIN LATERAL (
                SELECT count(DISTINCT m.tenant_id) AS active_7d
                FROM public.messages m
                JOIN public.conversations c ON c.id = m.conversation_id
                WHERE m.tenant_id NOT IN {EXCLUDED}
                  AND NOT c.sandbox
                  AND m.role = 'customer'
                  AND m.created_at >= active_since
                  AND m.created_at < cur_end
            ) d7
            CROSS JOIN LATERAL (
                SELECT
                    coalesce(sum(l.amount_kzt) FILTER (WHERE l.type = 'topup' AND l.created_at >= cur_start AND l.created_at < cur_end), 0)::bigint AS topups_kzt_cur,
                    coalesce(sum(l.amount_kzt) FILTER (WHERE l.type = 'topup' AND l.created_at >= prev_start AND l.created_at < prev_end), 0)::bigint AS topups_kzt_prev,
                    coalesce(-sum(l.amount_kzt) FILTER (WHERE l.type = 'charge' AND l.amount_kzt < 0 AND l.created_at >= cur_start AND l.created_at < cur_end), 0)::bigint AS charged_kzt_cur,
                    coalesce(-sum(l.amount_kzt) FILTER (WHERE l.type = 'charge' AND l.amount_kzt < 0 AND l.created_at >= prev_start AND l.created_at < prev_end), 0)::bigint AS charged_kzt_prev
                FROM public.ledger l
                WHERE l.tenant_id NOT IN {EXCLUDED}
                  AND l.created_at >= prev_start
                  AND l.created_at < cur_end
            ) l_stats
            CROSS JOIN LATERAL (
                SELECT
                    coalesce(sum(m.cost_usd) FILTER (WHERE m.role = 'bot' AND m.created_at >= cur_start AND m.created_at < cur_end), 0) AS cost_usd_cur,
                    coalesce(sum(m.cost_usd) FILTER (WHERE m.role = 'bot' AND m.created_at >= prev_start AND m.created_at < prev_end), 0) AS cost_usd_prev,
                    count(DISTINCT m.conversation_id) FILTER (WHERE m.role = 'customer' AND NOT c.sandbox AND m.created_at >= cur_start AND m.created_at < cur_end) AS dialogs_cur,
                    count(DISTINCT m.conversation_id) FILTER (WHERE m.role = 'customer' AND NOT c.sandbox AND m.created_at >= prev_start AND m.created_at < prev_end) AS dialogs_prev,
                    count(*) FILTER (WHERE m.role = 'bot' AND NOT c.sandbox AND m.created_at >= cur_start AND m.created_at < cur_end) AS bot_replies_cur,
                    count(*) FILTER (WHERE m.role = 'bot' AND NOT c.sandbox AND m.created_at >= prev_start AND m.created_at < prev_end) AS bot_replies_prev
                FROM public.messages m
                JOIN public.conversations c ON c.id = m.conversation_id
                WHERE m.tenant_id NOT IN {EXCLUDED}
                  AND m.created_at >= prev_start
                  AND m.created_at < cur_end
            ) m_stats
            CROSS JOIN LATERAL (
                SELECT
                    count(*) FILTER (WHERE ld.created_at >= cur_start AND ld.created_at < cur_end) AS leads_cur,
                    count(*) FILTER (WHERE ld.created_at >= prev_start AND ld.created_at < prev_end) AS leads_prev
                FROM public.leads ld
                LEFT JOIN public.conversations c ON c.id = ld.conversation_id
                WHERE ld.tenant_id NOT IN {EXCLUDED}
                  AND ld.status <> 'cancelled'
                  AND c.sandbox IS NOT TRUE
                  AND ld.created_at >= prev_start
                  AND ld.created_at < cur_end
            ) ld_stats
            WHERE {GATE}
        $$
        """  # noqa: S608
    )

    op.execute(
        f"""
        CREATE FUNCTION admin_summary_daily(
            cur_start timestamptz,
            cur_end timestamptz,
            tz text
        )
        RETURNS TABLE (
            day date,
            topups_kzt bigint,
            charged_kzt bigint,
            cost_usd numeric,
            dialogs bigint,
            bot_replies bigint,
            leads bigint
        )
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT
                d.day,
                coalesce(sum(d.topups_kzt), 0)::bigint AS topups_kzt,
                coalesce(sum(d.charged_kzt), 0)::bigint AS charged_kzt,
                coalesce(sum(d.cost_usd), 0) AS cost_usd,
                coalesce(sum(d.dialogs), 0)::bigint AS dialogs,
                coalesce(sum(d.bot_replies), 0)::bigint AS bot_replies,
                coalesce(sum(d.leads), 0)::bigint AS leads
            FROM (
                SELECT
                    timezone(tz, l.created_at)::date AS day,
                    coalesce(sum(l.amount_kzt) FILTER (WHERE l.type = 'topup'), 0)::bigint AS topups_kzt,
                    coalesce(-sum(l.amount_kzt) FILTER (WHERE l.type = 'charge' AND l.amount_kzt < 0), 0)::bigint AS charged_kzt,
                    0::numeric AS cost_usd,
                    0::bigint AS dialogs,
                    0::bigint AS bot_replies,
                    0::bigint AS leads
                FROM public.ledger l
                WHERE l.tenant_id NOT IN {EXCLUDED}
                  AND l.created_at >= cur_start
                  AND l.created_at < cur_end
                GROUP BY timezone(tz, l.created_at)::date

                UNION ALL

                SELECT
                    timezone(tz, m.created_at)::date AS day,
                    0::bigint,
                    0::bigint,
                    coalesce(sum(m.cost_usd) FILTER (WHERE m.role = 'bot'), 0),
                    count(DISTINCT m.conversation_id) FILTER (WHERE m.role = 'customer' AND NOT c.sandbox)::bigint,
                    count(*) FILTER (WHERE m.role = 'bot' AND NOT c.sandbox)::bigint,
                    0::bigint
                FROM public.messages m
                JOIN public.conversations c ON c.id = m.conversation_id
                WHERE m.tenant_id NOT IN {EXCLUDED}
                  AND m.created_at >= cur_start
                  AND m.created_at < cur_end
                GROUP BY timezone(tz, m.created_at)::date

                UNION ALL

                SELECT
                    timezone(tz, ld.created_at)::date AS day,
                    0::bigint,
                    0::bigint,
                    0::numeric,
                    0::bigint,
                    0::bigint,
                    count(*)::bigint
                FROM public.leads ld
                LEFT JOIN public.conversations c ON c.id = ld.conversation_id
                WHERE ld.tenant_id NOT IN {EXCLUDED}
                  AND ld.status <> 'cancelled'
                  AND c.sandbox IS NOT TRUE
                  AND ld.created_at >= cur_start
                  AND ld.created_at < cur_end
                GROUP BY timezone(tz, ld.created_at)::date
            ) d
            WHERE {GATE}
            GROUP BY d.day
            ORDER BY d.day ASC
        $$
        """  # noqa: S608
    )

    op.execute(
        f"""
        CREATE FUNCTION admin_attention_tenants(max_rows integer)
        RETURNS TABLE (
            tenant_id uuid,
            name text,
            status text,
            balance_kzt bigint,
            reasons text[],
            last_message_at timestamptz,
            created_at timestamptz
        )
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT
                t.id AS tenant_id,
                t.name::text AS name,
                t.status::text AS status,
                stats.balance_kzt,
                reasons_calc.reasons,
                stats.last_message_at,
                t.created_at
            FROM public.tenants t
            CROSS JOIN LATERAL (
                SELECT
                    coalesce((SELECT sum(l.amount_kzt) FROM public.ledger l WHERE l.tenant_id = t.id), 0)::bigint AS balance_kzt,
                    (
                        SELECT l.amount_kzt
                        FROM public.ledger l
                        WHERE l.tenant_id = t.id AND l.type = 'topup'
                        ORDER BY l.created_at DESC, l.id DESC
                        LIMIT 1
                    ) AS last_topup_kzt,
                    EXISTS (
                        SELECT 1 FROM public.channels c
                        WHERE c.tenant_id = t.id AND c.status = 'active'
                    ) AS has_active_channel,
                    EXISTS (
                        SELECT 1 FROM public.channels c
                        WHERE c.tenant_id = t.id AND c.status <> 'disabled'
                          AND c.last_error IS NOT NULL AND c.last_error <> ''
                    ) AS has_channel_error,
                    (
                        SELECT max(cv.last_message_at)
                        FROM public.conversations cv
                        WHERE cv.tenant_id = t.id AND NOT cv.sandbox AND cv.last_message_at IS NOT NULL
                    ) AS last_message_at,
                    EXISTS (
                        SELECT 1 FROM public.lead_webhooks w
                        WHERE w.tenant_id = t.id AND NOT w.is_active AND w.consecutive_failures >= 20
                    ) AS has_disabled_webhook
            ) stats
            CROSS JOIN LATERAL (
                SELECT array_remove(ARRAY[
                    CASE WHEN stats.balance_kzt <= 0 AND (t.status = 'active' OR stats.last_topup_kzt IS NOT NULL) THEN 'balance_empty' END,
                    CASE WHEN stats.has_channel_error THEN 'channel_error' END,
                    CASE WHEN t.status = 'active' AND NOT stats.has_active_channel THEN 'no_channel' END,
                    CASE WHEN stats.balance_kzt > 0 AND stats.last_topup_kzt IS NOT NULL AND stats.last_topup_kzt > 0 AND stats.balance_kzt * 100 <= 20 * stats.last_topup_kzt THEN 'balance_low' END,
                    CASE WHEN stats.has_disabled_webhook THEN 'webhook_disabled' END,
                    CASE WHEN t.status = 'onboarding' AND t.created_at < now() - interval '3 days' THEN 'onboarding_stuck' END,
                    CASE WHEN stats.last_message_at IS NOT NULL AND stats.last_message_at < now() - interval '3 days' THEN 'quiet' END
                ], NULL)::text[] AS reasons
            ) reasons_calc
            WHERE {GATE}
              AND t.id NOT IN {EXCLUDED}
              AND t.status <> 'suspended'
              AND cardinality(reasons_calc.reasons) > 0
            ORDER BY
                (CASE
                    WHEN 'balance_empty' = ANY(reasons_calc.reasons) THEN 100
                    WHEN 'channel_error' = ANY(reasons_calc.reasons) THEN 90
                    WHEN 'no_channel' = ANY(reasons_calc.reasons) THEN 70
                    WHEN 'balance_low' = ANY(reasons_calc.reasons) THEN 60
                    WHEN 'webhook_disabled' = ANY(reasons_calc.reasons) THEN 50
                    WHEN 'onboarding_stuck' = ANY(reasons_calc.reasons) THEN 30
                    ELSE 20
                END) DESC,
                cardinality(reasons_calc.reasons) DESC,
                stats.balance_kzt ASC,
                t.created_at ASC,
                t.id ASC
            LIMIT max_rows
        $$
        """  # noqa: S608
    )

    op.execute(
        f"""
        CREATE FUNCTION admin_db_info()
        RETURNS TABLE (
            db_size_bytes bigint,
            migration_version text
        )
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT
                pg_database_size(current_database())::bigint,
                (SELECT version_num::text FROM public.alembic_version LIMIT 1)
            WHERE {GATE}
        $$
        """  # noqa: S608
    )

    op.execute(
        f"""
        CREATE FUNCTION admin_audit_log(page_limit integer, before_id uuid)
        RETURNS TABLE (
            id uuid,
            created_at timestamptz,
            tenant_id uuid,
            tenant_name text,
            actor_id uuid,
            actor_name text,
            actor_email text,
            action text,
            details jsonb
        )
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT
                a.id,
                a.created_at,
                a.tenant_id,
                t.name::text AS tenant_name,
                a.actor_id,
                u.name::text AS actor_name,
                u.email::text AS actor_email,
                a.action::text AS action,
                a.details
            FROM public.audit_log a
            JOIN public.tenants t ON t.id = a.tenant_id
            LEFT JOIN public.users u ON u.id = a.actor_id
            WHERE {GATE}
              AND (
                  before_id IS NULL
                  OR (a.created_at, a.id) < (
                      (SELECT b.created_at FROM public.audit_log b WHERE b.id = before_id),
                      before_id
                  )
              )
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT page_limit
        $$
        """  # noqa: S608
    )

    for sig in SIGNATURES:
        op.execute(f"REVOKE ALL ON FUNCTION {sig} FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {sig} TO {role}")

    op.create_index("ix_audit_log_created_at_id", "audit_log", ["created_at", "id"])
    op.create_index("ix_messages_created_at", "messages", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_messages_created_at", table_name="messages")
    op.drop_index("ix_audit_log_created_at_id", table_name="audit_log")
    for sig in SIGNATURES:
        op.execute(f"DROP FUNCTION IF EXISTS {sig}")
