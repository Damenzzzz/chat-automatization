"""tender offer: calculation, supplier profile, documents, results

Revision ID: 0030
Revises: 0029
Create Date: 2026-12-22
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

from app.core.config import get_settings

revision: str = "0030"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CURRENT_TENANT = "nullif(current_setting('app.tenant_id', true), '')::uuid"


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


def upgrade() -> None:
    op.add_column("tenders", sa.Column("calc", JSONB()))
    op.add_column("tenders", sa.Column("result_amount_kzt", sa.BigInteger()))
    op.add_column("tenders", sa.Column("loss_reason", sa.String(500)))
    op.add_column("tenders", sa.Column("decided_at", sa.DateTime(timezone=True)))
    op.execute(
        "UPDATE tenders SET decided_at = updated_at WHERE stage IN ('won', 'lost')"
        " AND decided_at IS NULL"
    )

    op.create_table(
        "tender_profiles",
        *base_columns("tender_profiles"),
        sa.Column("name", sa.String(300), nullable=False),
        sa.Column("bin", sa.String(12), nullable=False),
        sa.Column("address", sa.String(500)),
        sa.Column("bank", sa.String(300)),
        sa.Column("iik", sa.String(34)),
        sa.Column("bik", sa.String(11)),
        sa.Column("director", sa.String(200)),
        sa.Column("phone", sa.String(32)),
        sa.Column("email", sa.String(254)),
        sa.UniqueConstraint("tenant_id", name=op.f("uq_tender_profiles_tenant_id")),
    )
    op.create_table(
        "tender_documents",
        *base_columns("tender_documents"),
        sa.Column("tender_id", sa.Uuid()),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("file_name", sa.String(255), nullable=False),
        sa.Column("file_key", sa.String(512), nullable=False),
        sa.Column("content_type", sa.String(100), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("valid_until", sa.Date()),
        sa.ForeignKeyConstraint(
            ["tender_id"],
            ["tenders.id"],
            name=op.f("fk_tender_documents_tender_id_tenders"),
            ondelete="CASCADE",
        ),
    )
    op.create_index(
        "ix_tender_documents_tenant_id_tender_id", "tender_documents", ["tenant_id", "tender_id"]
    )
    op.create_index("ix_tenders_tenant_id_decided_at", "tenders", ["tenant_id", "decided_at"])

    role = sa.make_url(get_settings().database_url).username or ""
    role = '"' + role.replace('"', '""') + '"'
    for table in ("tender_profiles", "tender_documents"):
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


def downgrade() -> None:
    op.drop_table("tender_documents")
    op.drop_table("tender_profiles")
    op.drop_index("ix_tenders_tenant_id_decided_at", table_name="tenders")
    for column in ("decided_at", "loss_reason", "result_amount_kzt", "calc"):
        op.drop_column("tenders", column)
