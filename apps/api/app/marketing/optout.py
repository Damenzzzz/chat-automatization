import re
import uuid
from datetime import UTC, datetime

import structlog
from sqlalchemy import func, or_, select

from app.channels.outbound import Outbound
from app.channels.types import ChannelConfig, ChannelError, OutgoingMessage
from app.core.poke import poke
from app.db.session import tenant_session
from app.models import CampaignRecipient, Channel, Conversation, Customer, Message, Tenant

log = structlog.get_logger()

OPT_OUT_WORDS = frozenset({"стоп", "stop", "тоқта", "отписаться"})
OPT_OUT_REPLY_RU = (
    "Хорошо, больше не будем присылать рассылки. Если появятся вопросы, пишите в любое время."
)
OPT_OUT_REPLY_KK = (
    "Жақсы, сізді таратылымдардан өшірдік. Егер сұрақтарыңыз болса, кез келген уақытта жаза аласыз."
)


def _words(text: str) -> list[str]:
    return re.sub(r"[\W_]+", " ", text, flags=re.UNICODE).casefold().split()


def is_opt_out_command(text: str) -> bool:
    words = _words(text)
    return len(words) == 1 and words[0] in OPT_OUT_WORDS


def opt_out_reply(text: str, customer_lang: str | None) -> str:
    words = _words(text)
    if (words and words[0] == "тоқта") or customer_lang == "kk":
        return OPT_OUT_REPLY_KK
    return OPT_OUT_REPLY_RU


async def handle_campaign_opt_out(
    channel: ChannelConfig,
    conversation_id: uuid.UUID,
    merged_text: str,
    external_id: str,
    customer_external_id: str,
    outbound: Outbound,
) -> bool:
    if not is_opt_out_command(merged_text):
        return False

    now = datetime.now(UTC)
    async with tenant_session(channel.tenant_id) as session:
        conversation = await session.scalar(
            select(Conversation)
            .where(Conversation.id == conversation_id)
            .with_for_update(key_share=True)
        )
        if conversation is None or conversation.sandbox:
            return False
        customer = await session.get(Customer, conversation.customer_id)
        if customer is None:
            return False
        received = await session.scalar(
            select(CampaignRecipient.id)
            .where(
                CampaignRecipient.customer_id == customer.id,
                # Сообщение могло дойти и тогда, когда итог отправки остался неизвестен.
                or_(
                    CampaignRecipient.status.in_(("sent", "sending")),
                    CampaignRecipient.reason == "uncertain",
                ),
            )
            .limit(1)
        )
        if received is None:
            return False

        existing = await session.scalar(
            select(Message).where(
                Message.conversation_id == conversation_id,
                Message.role == "customer",
                Message.external_id == external_id,
            )
        )
        if existing is not None and (existing.trace or {}).get("campaign_opt_out"):
            return True

        if existing is None:
            session.add(
                Message(
                    tenant_id=channel.tenant_id,
                    conversation_id=conversation_id,
                    role="customer",
                    external_id=external_id,
                    content=merged_text,
                    trace={"campaign_opt_out": True},
                )
            )
        else:
            existing.trace = {**(existing.trace or {}), "campaign_opt_out": True}

        if not customer.marketing_opt_out:
            customer.marketing_opt_out = True
            customer.marketing_opt_out_at = now

        can_send = (
            await session.scalar(
                select(Channel.id)
                .join(Tenant, Tenant.id == Channel.tenant_id)
                .where(
                    Channel.id == channel.id,
                    Channel.status != "disabled",
                    Channel.paused.is_(False),
                    Tenant.status != "suspended",
                )
            )
            is not None
        )
        reply = opt_out_reply(merged_text, customer.lang)
        delivered = False
        if can_send:
            try:
                await outbound.send(channel.id, customer_external_id, OutgoingMessage(text=reply))
                delivered = True
            except ChannelError as exc:
                log.warning(
                    "campaign.opt_out_reply_failed",
                    channel_id=str(channel.id),
                    error=str(exc),
                )
        session.add(
            Message(
                tenant_id=channel.tenant_id,
                conversation_id=conversation_id,
                role="bot",
                content=reply,
                trace={"steps": [{"node": "campaign_opt_out", "delivered": delivered}]},
            )
        )
        conversation.last_message_at = func.now()
    await poke(channel.tenant_id)
    return True
