import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.db.session import make_engine
from tests.conftest import APP_URL

SECRET = "+7 701 555 44 33, хочу пионы на Абая 10"


async def test_sql_error_does_not_carry_customer_text(database: None) -> None:
    engine = make_engine(APP_URL.render_as_string(hide_password=False))
    try:
        with pytest.raises(DBAPIError) as info:
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1 / 0, CAST(:p AS text)"), {"p": SECRET})
    finally:
        await engine.dispose()
    assert SECRET not in str(info.value)
    assert "hidden" in str(info.value)
