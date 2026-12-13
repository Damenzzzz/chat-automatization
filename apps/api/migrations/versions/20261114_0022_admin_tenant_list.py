from collections.abc import Sequence

from alembic import op
from sqlalchemy import make_url

from app.core.config import get_settings

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SIGNATURE = "admin_list_tenants(text, integer, integer)"


def upgrade() -> None:
    role = f'"{make_url(get_settings().database_url).username}"'
    op.execute(
        """
        CREATE FUNCTION admin_list_tenants(search_name text, page_limit integer, page_offset integer)
        RETURNS TABLE (
            id uuid,
            name text,
            status text,
            created_at timestamptz,
            balance_kzt numeric,
            last_topup_at timestamptz,
            spent_30d_kzt numeric
        )
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT t.id, t.name::text, t.status::text, t.created_at,
                   stats.balance_kzt, stats.last_topup_at, stats.spent_30d_kzt
            FROM (
                SELECT t.id, t.name, t.status, t.created_at
                FROM public.tenants t
                WHERE current_setting('app.tenant_id', true)
                      = '5a705e00-0000-4000-8000-000000000001'
                  AND t.id <> '5a705e00-0000-4000-8000-000000000001'::uuid
                  AND strpos(lower(t.name), lower(search_name)) > 0
                ORDER BY t.created_at DESC, t.id DESC
                LIMIT page_limit OFFSET page_offset
            ) t
            CROSS JOIN LATERAL (
                SELECT coalesce(sum(l.amount_kzt), 0) AS balance_kzt,
                       max(l.created_at) FILTER (WHERE l.type = 'topup') AS last_topup_at,
                       coalesce(-sum(l.amount_kzt) FILTER (
                           WHERE l.type = 'charge' AND l.created_at >= now() - interval '30 days'
                       ), 0) AS spent_30d_kzt
                FROM public.ledger l
                WHERE l.tenant_id = t.id
            ) stats
            ORDER BY t.created_at DESC, t.id DESC
        $$
        """
    )
    op.execute(f"REVOKE ALL ON FUNCTION {SIGNATURE} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {SIGNATURE} TO {role}")


def downgrade() -> None:
    op.execute(f"DROP FUNCTION IF EXISTS {SIGNATURE}")
