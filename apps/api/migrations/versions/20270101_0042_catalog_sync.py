"""google sheet auto sync

Revision ID: 0042
Revises: 0041
Create Date: 2027-01-01
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy import make_url

from app.core.config import get_settings

revision: str = "0042"
down_revision: str | None = "0041"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    role = f'"{make_url(get_settings().database_url).username}"'
    op.add_column(
        "catalog_sources",
        sa.Column("auto_sync", sa.Boolean, nullable=False, server_default=sa.text("false")),
    )
    op.add_column("catalog_sources", sa.Column("checked_at", sa.DateTime(timezone=True)))
    op.add_column("catalog_sources", sa.Column("sync_error", sa.String(64)))
    op.add_column("catalog_sources", sa.Column("file_hash", sa.String(64)))
    op.add_column("products", sa.Column("missing_since", sa.DateTime(timezone=True)))
    op.execute(
        """
        CREATE FUNCTION due_catalog_syncs(every_minutes int)
        RETURNS TABLE (tenant_id uuid, source_id uuid)
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT s.tenant_id, s.id FROM catalog_sources s
            JOIN tenants t ON t.id = s.tenant_id
            WHERE s.auto_sync AND s.type = 'gsheet' AND t.status <> 'suspended'
              AND (s.checked_at IS NULL
                   OR s.checked_at <= now() - make_interval(mins => every_minutes))
            ORDER BY s.checked_at NULLS FIRST
        $$
        """
    )
    op.execute("REVOKE ALL ON FUNCTION due_catalog_syncs(int) FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION due_catalog_syncs(int) TO {role}")


def downgrade() -> None:
    op.execute("DROP FUNCTION IF EXISTS due_catalog_syncs(int)")
    op.drop_column("products", "missing_since")
    for column in ("file_hash", "sync_error", "checked_at", "auto_sync"):
        op.drop_column("catalog_sources", column)
