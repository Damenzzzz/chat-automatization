from typing import Any

import pytest
import sentry_sdk
from pydantic import SecretStr

from app.core.config import get_settings
from app.core.monitoring import PRIVATE, init_monitoring, scrub_event, scrub_text


def test_disabled_without_dsn() -> None:
    assert not init_monitoring(get_settings(), "api")
    assert not sentry_sdk.get_client().is_active()


def test_private_data_is_never_collected(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: calls.append(kw))
    settings = get_settings().model_copy(update={"sentry_dsn": SecretStr("https://k@s.io/1")})

    assert init_monitoring(settings, "worker")
    options = calls[0]
    assert options["data_collection"] is PRIVATE
    assert options["max_request_body_size"] == "never"
    assert PRIVATE["http_bodies"] == [] and PRIVATE["stack_frame_variables"] is False
    assert PRIVATE["url_query_params"] == {"mode": "off"}
    assert PRIVATE["database_query_data"] is False and PRIVATE["user_info"] is False


@pytest.mark.parametrize(
    ("raw", "secret"),
    [
        ('invalid input syntax for type integer: "хочу пионы на Абая 10"', "Абая"),
        ("Key (phone)=(+7 701 555 44 33) already exists.", "555"),
        ("звонить 8 (701) 555-44-33", "555"),
        ("bad value 'Айгерим'", "Айгерим"),
    ],
)
def test_error_texts_lose_customer_values(raw: str, secret: str) -> None:
    assert secret not in scrub_text(raw)


def test_event_keeps_stack_but_drops_request_and_user() -> None:
    event: Any = {
        "exception": {"values": [{"type": "DataError", "value": 'bad "+77015554433"'}]},
        "request": {"data": "текст покупателя"},
        "user": {"ip_address": "203.0.113.7"},
        "logentry": {"message": "x %s", "params": ["секрет"]},
    }
    out: Any = scrub_event(event, {})
    assert out["exception"]["values"][0]["type"] == "DataError"
    assert "5554433" not in str(out) and "текст" not in str(out) and "203.0.113.7" not in str(out)
    assert "секрет" not in str(out)
