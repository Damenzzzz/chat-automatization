import re
from typing import TYPE_CHECKING, Any

import sentry_sdk

from app.core.config import Settings

if TYPE_CHECKING:
    from sentry_sdk._types import DataCollectionUserOptions, Event, Hint

OFF: Any = {"mode": "off"}
# В запросах, переменных и SQL лежат тексты покупателей и телефоны: наружу только стек.
PRIVATE: "DataCollectionUserOptions" = {
    "user_info": False,
    "cookies": OFF,
    "http_headers": {"request": OFF},
    "http_bodies": [],
    "url_query_params": OFF,
    "gen_ai": {"inputs": False, "outputs": False},
    "database_query_data": False,
    "queues": False,
    "stack_frame_variables": False,
}
QUOTED = re.compile(r"\"[^\"]*\"|'[^']*'|«[^»]*»|\([^()]*\)=\([^()]*\)")
DIGITS = re.compile(r"\d[\d\s()+-]{5,}\d")


def scrub_text(value: str) -> str:
    """Postgres и httpx повторяют в тексте ошибки значения: телефон, запрос, адрес."""
    return DIGITS.sub("…", QUOTED.sub("…", value))


def scrub_event(event: "Event", hint: "Hint") -> "Event":
    for exc in (event.get("exception") or {}).get("values") or []:
        if exc.get("value"):
            exc["value"] = scrub_text(str(exc["value"]))
    logentry = event.get("logentry")
    if isinstance(logentry, dict):
        logentry.pop("params", None)
    event.pop("request", None)
    event.pop("user", None)
    return event


def init_monitoring(settings: Settings, component: str) -> bool:
    dsn = settings.sentry_dsn.get_secret_value()
    if not dsn:
        return False
    sentry_sdk.init(
        dsn=dsn,
        environment=settings.env,
        release=settings.sentry_release or None,
        server_name=component,
        data_collection=PRIVATE,
        max_request_body_size="never",
        before_send=scrub_event,
        traces_sample_rate=0.0,
    )
    return True
