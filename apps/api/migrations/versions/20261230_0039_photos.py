"""customer photos

Revision ID: 0039
Revises: 0038
Create Date: 2026-12-30
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.core.config import get_settings

revision: str = "0039"
down_revision: str | None = "0038"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CURRENT_TENANT = "nullif(current_setting('app.tenant_id', true), '')::uuid"
SIGNATURE = "expired_photos(integer, integer)"


def upgrade() -> None:
    op.create_table(
        "photos",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("conversation_id", sa.Uuid(), nullable=True),
        sa.Column("storage_key", sa.String(200), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_photos")),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_photos_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_photos_conversation_id_conversations"),
            ondelete="SET NULL",
        ),
    )
    op.create_index(op.f("ix_photos_tenant_id"), "photos", ["tenant_id"])
    op.create_index(op.f("ix_photos_conversation_id"), "photos", ["conversation_id"])
    op.create_index("ix_photos_created_at", "photos", ["created_at"])

    role = sa.make_url(get_settings().database_url).username or ""
    role = '"' + role.replace('"', '""') + '"'
    op.execute("ALTER TABLE photos ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY tenant_isolation ON photos "
        f"USING (tenant_id = {CURRENT_TENANT}) WITH CHECK (tenant_id = {CURRENT_TENANT})"
    )
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON photos TO {role}")
    # Фото из чата сайта сохраняется раньше диалога, поэтому без диалога живёт ещё сутки.
    op.execute(
        """
        CREATE FUNCTION expired_photos(keep_days integer, max_rows integer)
        RETURNS TABLE (tenant_id uuid, id uuid, storage_key varchar)
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT p.tenant_id, p.id, p.storage_key FROM photos p
            WHERE p.created_at < now() - make_interval(days => keep_days)
               OR (p.conversation_id IS NULL AND p.created_at < now() - interval '1 day')
            ORDER BY p.created_at
            LIMIT max_rows
        $$
        """
    )
    op.execute(f"REVOKE ALL ON FUNCTION {SIGNATURE} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {SIGNATURE} TO {role}")


def downgrade() -> None:
    op.execute(f"DROP FUNCTION IF EXISTS {SIGNATURE}")
    op.drop_table("photos")
