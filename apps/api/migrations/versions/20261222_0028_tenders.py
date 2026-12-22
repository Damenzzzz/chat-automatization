"""tender searches and tenders

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-22
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ARRAY, JSONB

from app.core.config import get_settings

revision: str = "0028"
down_revision: str | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CURRENT_TENANT = "nullif(current_setting('app.tenant_id', true), '')::uuid"
OLD_KINDS = "('digest', 'stock', 'followup', 'lead_reminders')"
NEW_KINDS = "('digest', 'stock', 'followup', 'lead_reminders', 'tenders')"
STAGES = "('new', 'watching', 'preparing', 'submitted', 'won', 'lost', 'skipped')"


def base_columns(table: str) -> list[sa.Column[Any] | sa.Constraint]:
    return [
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f(f"fk_{table}_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{table}")),
    ]


def kinds(value: str) -> None:
    for table in ("automations", "automation_runs"):
        op.drop_constraint(op.f(f"ck_{table}_kind"), table, type_="check")
        op.create_check_constraint(op.f(f"ck_{table}_kind"), table, f"kind IN {value}")


def upgrade() -> None:
    op.create_table(
        "tender_searches",
        *base_columns("tender_searches"),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("keywords", ARRAY(sa.String(100)), nullable=False),
        sa.Column("minus_words", ARRAY(sa.String(100)), server_default="{}", nullable=False),
        sa.Column("regions", ARRAY(sa.String(16)), server_default="{}", nullable=False),
        sa.Column("amount_min", sa.BigInteger()),
        sa.Column("amount_max", sa.BigInteger()),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("last_checked_at", sa.DateTime(timezone=True)),
    )
    op.create_table(
        "tenders",
        *base_columns("tenders"),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("portal", sa.String(16), nullable=False),
        sa.Column("external_id", sa.String(64), nullable=False),
        sa.Column("lot_number", sa.String(64)),
        sa.Column("announce_number", sa.String(64)),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text()),
        sa.Column("customer_name", sa.String(500)),
        sa.Column("customer_bin", sa.String(12)),
        sa.Column("amount_kzt", sa.BigInteger()),
        sa.Column("quantity", sa.Numeric(18, 3)),
        sa.Column("kato", ARRAY(sa.String(16)), server_default="{}", nullable=False),
        sa.Column("place", sa.String(300)),
        sa.Column("method", sa.String(300)),
        sa.Column("portal_status", sa.String(300)),
        sa.Column("deadline_at", sa.DateTime(timezone=True)),
        sa.Column("published_at", sa.DateTime(timezone=True)),
        sa.Column("url", sa.String(2048)),
        sa.Column("files", JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False),
        sa.Column("search_id", sa.Uuid()),
        sa.Column("stage", sa.String(16), server_default="new", nullable=False),
        sa.Column("our_price_kzt", sa.BigInteger()),
        sa.Column("cost_kzt", sa.BigInteger()),
        sa.Column("note", sa.Text()),
        sa.Column("checklist", JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False),
        sa.Column("analysis", JSONB()),
        sa.ForeignKeyConstraint(
            ["search_id"],
            ["tender_searches.id"],
            name=op.f("fk_tenders_search_id_tender_searches"),
            ondelete="SET NULL",
        ),
        sa.CheckConstraint("source IN ('goszakup', 'manual')", name=op.f("ck_tenders_source")),
        sa.CheckConstraint(f"stage IN {STAGES}", name=op.f("ck_tenders_stage")),
        sa.CheckConstraint(
            "portal IN ('goszakup', 'samruk', 'mitwork', 'other')", name=op.f("ck_tenders_portal")
        ),
        sa.UniqueConstraint(
            "tenant_id",
            "source",
            "external_id",
            name=op.f("uq_tenders_tenant_id_source_external_id"),
        ),
    )
    op.create_index(op.f("ix_tenders_search_id"), "tenders", ["search_id"])
    op.create_index(
        "ix_tenders_tenant_id_stage_deadline_at", "tenders", ["tenant_id", "stage", "deadline_at"]
    )
    role = sa.make_url(get_settings().database_url).username or ""
    role = '"' + role.replace('"', '""') + '"'
    for table in ("tender_searches", "tenders"):
        op.create_index(op.f(f"ix_{table}_tenant_id"), table, ["tenant_id"])
        op.execute(
            f"CREATE TRIGGER set_updated_at BEFORE UPDATE ON {table} "
            "FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
        )
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table} "
            f"USING (tenant_id = {CURRENT_TENANT}) WITH CHECK (tenant_id = {CURRENT_TENANT})"
        )
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {table} TO {role}")
    kinds(NEW_KINDS)


def downgrade() -> None:
    op.execute("DELETE FROM automation_runs WHERE kind = 'tenders'")
    op.execute("DELETE FROM automations WHERE kind = 'tenders'")
    kinds(OLD_KINDS)
    op.drop_table("tenders")
    op.drop_table("tender_searches")
