"""Add nullable geometry_polyline and geometry_source columns to edges

Revision ID: 0002_add_edge_geometry_columns
Revises: 0001_initial_rydr_schema
Create Date: 2026-12-07 22:45:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "0002_add_edge_geometry_columns"
down_revision: Union[str, None] = "0001_initial_rydr_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("edges", sa.Column("geometry_polyline", sa.Text(), nullable=True))
    op.add_column("edges", sa.Column("geometry_source", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("edges") as batch_op:
        batch_op.drop_column("geometry_source")
        batch_op.drop_column("geometry_polyline")
