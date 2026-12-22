import itertools
import re
import secrets
import uuid
from datetime import UTC, datetime
from typing import Any

import structlog
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.channels.types import ChannelConfig, TemplateMessage
from app.channels.whatsapp import OPT_OUT_BUTTONS, OPT_OUT_PAYLOAD
from app.core.poke import poke
from app.db.session import tenant_session
from app.models import Customer, MessageTemplate

log = structlog.get_logger()

NAME_VAR = re.compile(r"\{имя\}", re.IGNORECASE)
LEADING_VAR = re.compile(r"^\{имя\}", re.IGNORECASE)
TRAILING_VAR = re.compile(r"\{имя\}$", re.IGNORECASE)
ADJACENT_VARS = re.compile(r"\{имя\}\s*\{имя\}", re.IGNORECASE)
BRACES = re.compile(r"[{}]")
BODY_LIMIT = 1024
NAME_EXAMPLE = "Айгерим"
NAME_FALLBACK = {"ru": "друзья", "kk": "достар"}
REASON_LIMIT = 200

# Значения event и status у Meta; неизвестное значение статус не меняет.
META_STATUS = {
    "APPROVED": "approved",
    "REINSTATED": "approved",
    "FLAGGED": "approved",
    "PENDING": "pending",
    "IN_APPEAL": "pending",
    "REJECTED": "rejected",
    "LIMIT_EXCEEDED": "rejected",
    "PAUSED": "paused",
    "DISABLED": "disabled",
    "ARCHIVED": "disabled",
    "PENDING_DELETION": "disabled",
    "DELETED": "disabled",
}
EDITABLE = frozenset({"draft", "rejected"})


def template_problems(body: str) -> list[str]:
    text = body.strip()
    if not text:
        return ["template_body_empty"]
    problems = []
    if BRACES.search(NAME_VAR.sub("", text)):
        problems.append("template_unknown_variable")
    if LEADING_VAR.search(text) or TRAILING_VAR.search(text):
        problems.append("template_variable_at_edge")
    if ADJACENT_VARS.search(text):
        problems.append("template_variables_adjacent")
    if len(meta_body(text)[0]) > BODY_LIMIT:
        problems.append("template_body_too_long")
    return problems


def meta_body(body: str) -> tuple[str, int]:
    counter = itertools.count(1)
    text = NAME_VAR.sub(lambda _: "{{" + str(next(counter)) + "}}", body.strip())
    return text, next(counter) - 1


def new_meta_name() -> str:
    return f"satushy_{secrets.token_hex(6)}"


def _components(template: MessageTemplate) -> list[dict[str, Any]]:
    text, count = meta_body(template.body)
    body: dict[str, Any] = {"type": "BODY", "text": text}
    if count:
        body["example"] = {"body_text": [[NAME_EXAMPLE] * count]}
    components = [body]
    if template.category == "MARKETING":
        button = {"type": "QUICK_REPLY", "text": OPT_OUT_BUTTONS[template.lang]}
        components.append({"type": "BUTTONS", "buttons": [button]})
    return components


def create_payload(template: MessageTemplate) -> dict[str, Any]:
    return {
        "name": template.name,
        "language": template.lang,
        "category": template.category,
        "components": _components(template),
    }


def edit_payload(template: MessageTemplate) -> dict[str, Any]:
    return {"category": template.category, "components": _components(template)}


def _name_value(customer_name: str | None, lang: str) -> str:
    return " ".join((customer_name or "").split()) or NAME_FALLBACK.get(lang, NAME_FALLBACK["ru"])


def template_message(template: MessageTemplate, customer_name: str | None) -> TemplateMessage:
    _, count = meta_body(template.body)
    return TemplateMessage(
        name=template.name,
        lang=template.lang,
        params=[_name_value(customer_name, template.lang)] * count,
        opt_out_payload=OPT_OUT_PAYLOAD if template.category == "MARKETING" else None,
    )


def render_template_text(template: MessageTemplate, customer_name: str | None) -> str:
    name = _name_value(customer_name, template.lang)
    text = NAME_VAR.sub(lambda _: name, template.body.strip())
    if template.category == "MARKETING":
        text = f"{text}\n\n[{OPT_OUT_BUTTONS[template.lang]}]"
    return text


def apply_meta_status(
    template: MessageTemplate, raw_status: Any, reason: Any, now: datetime | None = None
) -> bool:
    status = META_STATUS.get(str(raw_status or "").upper())
    if status is None:
        return False
    template.status = status
    clean = str(reason or "").strip()
    template.rejection_reason = (
        clean[:REASON_LIMIT] if status == "rejected" and clean and clean != "NONE" else None
    )
    template.updated_at = now or datetime.now(UTC)
    return True


def meta_error_reason(message: str) -> str:
    return f"Meta не приняла шаблон: {message}"[:REASON_LIMIT]


async def approved_template(
    db: AsyncSession, template_id: uuid.UUID | None
) -> MessageTemplate | None:
    if template_id is None:
        return None
    template = await db.get(MessageTemplate, template_id)
    if template is None or template.status != "approved" or template.category != "MARKETING":
        return None
    return template


async def apply_template_updates(channel: ChannelConfig, updates: list[dict[str, Any]]) -> int:
    changed = 0
    async with tenant_session(channel.tenant_id) as session:
        for update_ in updates:
            meta_id = str(update_.get("message_template_id") or "")
            if not meta_id:
                continue
            template = await session.scalar(
                select(MessageTemplate).where(
                    MessageTemplate.channel_id == channel.id,
                    MessageTemplate.meta_id == meta_id,
                )
            )
            if template is not None and apply_meta_status(
                template, update_.get("event"), update_.get("reason")
            ):
                changed += 1
    if changed:
        log.info("template.status_updated", channel_id=str(channel.id), count=changed)
        await poke(channel.tenant_id)
    return changed


async def apply_marketing_stops(channel: ChannelConfig, wa_ids: list[str]) -> None:
    if not wa_ids:
        return
    async with tenant_session(channel.tenant_id) as session:
        await session.execute(
            update(Customer)
            .where(
                Customer.channel == "whatsapp",
                Customer.external_id.in_(wa_ids),
                Customer.marketing_opt_out.is_(False),
            )
            .values(marketing_opt_out=True, marketing_opt_out_at=datetime.now(UTC))
        )
