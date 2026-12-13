from collections.abc import Sequence

from alembic import op

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

INDEX = "ix_ledger_tenant_id_created_at_id"


def upgrade() -> None:
    op.create_index(INDEX, "ledger", ["tenant_id", "created_at", "id"])


def downgrade() -> None:
    op.drop_index(INDEX, table_name="ledger")
