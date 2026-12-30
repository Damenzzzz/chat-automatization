from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0038"
down_revision: str | None = "0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("conversations", sa.Column("helpful", sa.Boolean(), nullable=True))
    op.add_column("conversations", sa.Column("rated_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index(
        "ix_conversations_rated_at",
        "conversations",
        ["tenant_id", "rated_at"],
        postgresql_where=sa.text("rated_at IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ix_conversations_rated_at", table_name="conversations")
    op.drop_column("conversations", "rated_at")
    op.drop_column("conversations", "helpful")
