from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.core.config import get_settings

revision: str = "0031"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CURRENT_TENANT = "nullif(current_setting('app.tenant_id', true), '')::uuid"
TABLE = "message_templates"


def upgrade() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("channel_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("name", sa.String(512), nullable=False),
        sa.Column("lang", sa.String(8), server_default="ru", nullable=False),
        sa.Column("category", sa.String(16), server_default="MARKETING", nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("status", sa.String(16), server_default="draft", nullable=False),
        sa.Column("rejection_reason", sa.String(200), nullable=True),
        sa.Column("meta_id", sa.String(64), nullable=True),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{TABLE}")),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f(f"fk_{TABLE}_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["channel_id"],
            ["channels.id"],
            name=op.f(f"fk_{TABLE}_channel_id_channels"),
            ondelete="CASCADE",
        ),
        sa.CheckConstraint("lang IN ('ru', 'kk')", name=op.f(f"ck_{TABLE}_lang")),
        sa.CheckConstraint(
            "category IN ('MARKETING', 'UTILITY')", name=op.f(f"ck_{TABLE}_category")
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')",
            name=op.f(f"ck_{TABLE}_status"),
        ),
        sa.UniqueConstraint(
            "channel_id", "name", "lang", name=op.f(f"uq_{TABLE}_channel_id_name_lang")
        ),
    )
    op.create_index(op.f(f"ix_{TABLE}_channel_id"), TABLE, ["channel_id"])
    op.create_index(op.f(f"ix_{TABLE}_tenant_id"), TABLE, ["tenant_id"])

    op.add_column("campaigns", sa.Column("template_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_campaigns_template_id_message_templates"),
        "campaigns",
        TABLE,
        ["template_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.add_column("campaign_recipients", sa.Column("via", sa.String(16), nullable=True))

    role = sa.make_url(get_settings().database_url).username or ""
    role = '"' + role.replace('"', '""') + '"'
    op.execute(f"ALTER TABLE {TABLE} ENABLE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY tenant_isolation ON {TABLE} "
        f"USING (tenant_id = {CURRENT_TENANT}) WITH CHECK (tenant_id = {CURRENT_TENANT})"
    )
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {TABLE} TO {role}")


def downgrade() -> None:
    op.drop_column("campaign_recipients", "via")
    op.drop_constraint(
        op.f("fk_campaigns_template_id_message_templates"), "campaigns", type_="foreignkey"
    )
    op.drop_column("campaigns", "template_id")
    op.drop_table(TABLE)
