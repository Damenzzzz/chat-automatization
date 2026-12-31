import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, Protocol

from pydantic import BaseModel, Field

PHOTO_TYPES = ("image/jpeg", "image/png", "image/webp")

ChannelType = Literal["telegram", "whatsapp", "web", "instagram"]


class ChannelError(Exception):
    pass


class Media(BaseModel):
    kind: Literal["audio", "image"] = "audio"
    file_id: str
    photo_id: str | None = None
    mime_type: str | None = None
    size: int | None = None


class IncomingMessage(BaseModel):
    channel_id: uuid.UUID
    external_id: str
    customer_external_id: str
    text: str = ""
    media: list[Media] = Field(default_factory=list)
    received_at: datetime
    customer_name: str | None = None
    page: dict[str, str] | None = None


class Button(BaseModel):
    title: str
    payload: str


class ProductCard(BaseModel):
    title: str
    caption: str
    image_url: str | None = None
    # Своё фото магазина. В поток чата сайта не попадает: там его берут по ссылке.
    photo: bytes | None = Field(default=None, exclude=True, repr=False)
    product_id: uuid.UUID | None = None
    price: int | None = None
    stock: int | None = None
    buttons: list[Button] = Field(default_factory=list)


class TemplateMessage(BaseModel):
    name: str
    lang: str
    params: list[str] = Field(default_factory=list)
    opt_out_payload: str | None = None


class OutgoingMessage(BaseModel):
    text: str = ""
    cards: list[ProductCard] = Field(default_factory=list)
    buttons: list[Button] = Field(default_factory=list)


@dataclass(frozen=True)
class ChannelConfig:
    id: uuid.UUID
    tenant_id: uuid.UUID
    type: str
    status: str
    webhook_secret: str | None = None
    domain: str | None = None
    widget: dict[str, Any] = field(default_factory=dict)
    paused: bool = False
    credentials: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class CheckResult:
    ok: bool
    display_name: str | None = None
    error: str | None = None


class ChannelAdapter(Protocol):
    type: str

    def parse(self, channel: ChannelConfig, payload: dict[str, Any]) -> list[IncomingMessage]: ...

    async def send(
        self, channel: ChannelConfig, customer_external_id: str, message: OutgoingMessage
    ) -> None: ...

    async def download(self, channel: ChannelConfig, media: Media) -> bytes: ...

    async def acknowledge(self, channel: ChannelConfig, message: IncomingMessage) -> None: ...

    async def check(self, channel: ChannelConfig) -> CheckResult: ...
