import uuid
from collections.abc import Mapping

import structlog

from app.channels.store import load_channel
from app.channels.types import (
    ChannelAdapter,
    ChannelConfig,
    ChannelError,
    IncomingMessage,
    Media,
    OutgoingMessage,
    TemplateMessage,
)

log = structlog.get_logger()


class Outbound:
    def __init__(self, adapters: Mapping[str, ChannelAdapter]) -> None:
        self.adapters = adapters

    async def _resolve(self, channel_id: uuid.UUID) -> tuple[ChannelConfig, ChannelAdapter]:
        channel = await load_channel(channel_id)
        if channel is None:
            raise ChannelError("канал не найден")
        if channel.status == "disabled":
            raise ChannelError("канал отключён")
        adapter = self.adapters.get(channel.type)
        if adapter is None:
            raise ChannelError(f"нет адаптера для канала {channel.type}")
        return channel, adapter

    async def send(
        self, channel_id: uuid.UUID, customer_external_id: str, message: OutgoingMessage
    ) -> None:
        channel, adapter = await self._resolve(channel_id)
        await adapter.send(channel, customer_external_id, message)

    async def send_template(
        self, channel_id: uuid.UUID, customer_external_id: str, message: TemplateMessage
    ) -> None:
        channel, adapter = await self._resolve(channel_id)
        send = getattr(adapter, "send_template", None)
        if send is None:
            raise ChannelError(f"канал {channel.type} не отправляет шаблоны")
        await send(channel, customer_external_id, message)

    async def download(self, channel_id: uuid.UUID, media: Media) -> bytes:
        channel, adapter = await self._resolve(channel_id)
        return await adapter.download(channel, media)

    async def acknowledge(self, channel_id: uuid.UUID, message: IncomingMessage) -> None:
        try:
            channel, adapter = await self._resolve(channel_id)
            await adapter.acknowledge(channel, message)
        except ChannelError as exc:
            log.warning("channel.ack_failed", channel_id=str(channel_id), error=str(exc))

    async def typing(
        self, channel_id: uuid.UUID, customer_external_id: str, message_id: str | None = None
    ) -> None:
        try:
            channel, adapter = await self._resolve(channel_id)
            show = getattr(adapter, "typing", None)
            if show is not None:
                await show(channel, customer_external_id, message_id)
        except ChannelError as exc:
            log.warning("channel.typing_failed", channel_id=str(channel_id), error=str(exc))
