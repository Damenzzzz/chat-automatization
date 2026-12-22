"""ingest jobs accept xls

Revision ID: 0033
Revises: 0029
Create Date: 2026-12-22
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0033"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(op.f("ck_ingest_jobs_file_type"), "ingest_jobs", type_="check")
    op.create_check_constraint(
        op.f("ck_ingest_jobs_file_type"), "ingest_jobs", "file_type IN ('xlsx', 'xls', 'csv')"
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_ingest_jobs_file_type"), "ingest_jobs", type_="check")
    op.execute("UPDATE ingest_jobs SET file_type = 'xlsx' WHERE file_type = 'xls'")
    op.create_check_constraint(
        op.f("ck_ingest_jobs_file_type"), "ingest_jobs", "file_type IN ('xlsx', 'csv')"
    )
