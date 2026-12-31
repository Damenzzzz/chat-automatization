import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from app.channels.http import MEDIA_LIMITS, ChannelHttp
from app.channels.outgoing import button_text, clip, split_text
from app.channels.types import (
    PHOTO_TYPES,
    Button,
    ChannelConfig,
    ChannelError,
    CheckResult,
    IncomingMessage,
    Media,
    OutgoingMessage,
    ProductCard,
)

API = "https://api.telegram.org"
TOKEN = re.compile(r"^\d+:[A-Za-z0-9_-]{20,}$")
TEXT_LIMIT = 4096
CAPTION_LIMIT = 1024
CALLBACK_PREFIX = "cb:"
ATTACHMENTS = {
    "photo": "фото",
    "video": "видео",
    "video_note": "видео",
    "document": "файл",
    "sticker": "стикер",
    "location": "геолокацию",
    "contact": "контакт",
}


@dataclass(frozen=True)
class PostChannel:
    chat_id: str
    title: str
    can_post: bool


class TelegramApiError(ChannelError):
    def __init__(self, code: int | None, description: str) -> None:
        super().__init__(f"telegram: {description}")
        self.code = code


def _keyboard(buttons: list[Button]) -> dict[str, Any]:
    rows = [[{"text": b.title, "callback_data": b.payload}] for b in buttons]
    return {"inline_keyboard": rows}


def _full_name(sender: dict[str, Any]) -> str | None:
    parts = [sender.get("first_name"), sender.get("last_name")]
    return " ".join(p for p in parts if p) or None


def _photo(message: dict[str, Any]) -> Media | None:
    """Самый большой из размеров, что присылает Telegram, или картинка, отправленная файлом."""
    sizes = [
        s for s in message.get("photo") or [] if (s.get("file_size") or 0) <= MEDIA_LIMITS["image"]
    ]
    if sizes:
        best = max(sizes, key=lambda s: s.get("width", 0) * s.get("height", 0))
        return Media(
            kind="image",
            file_id=best["file_id"],
            mime_type="image/jpeg",
            size=best.get("file_size"),
        )
    document = message.get("document") or {}
    if document.get("mime_type") in PHOTO_TYPES:
        return Media(
            kind="image",
            file_id=document["file_id"],
            mime_type=document["mime_type"],
            size=document.get("file_size"),
        )
    return None


class TelegramAdapter:
    type = "telegram"

    def __init__(self, transport: httpx.AsyncBaseTransport | None = None, **http: Any) -> None:
        self.http = ChannelHttp("telegram", transport=transport, **http)

    async def call(self, token: str, method: str, **payload: Any) -> Any:
        response = await self.http.request("POST", f"{API}/bot{token}/{method}", json=payload)
        return self._result(response)

    def _result(self, response: httpx.Response) -> Any:
        try:
            body = response.json()
        except ValueError:
            raise ChannelError(f"telegram: неверный ответ (HTTP {response.status_code})") from None
        if not body.get("ok"):
            raise TelegramApiError(body.get("error_code"), str(body.get("description", "ошибка")))
        return body["result"]

    async def get_me(self, token: str) -> dict[str, Any]:
        me: dict[str, Any] = await self.call(token, "getMe")
        return me

    async def set_webhook(self, token: str, url: str, secret: str) -> None:
        await self.call(
            token,
            "setWebhook",
            url=url,
            secret_token=secret,
            allowed_updates=["message", "callback_query"],
            drop_pending_updates=True,
        )

    async def delete_webhook(self, token: str) -> None:
        await self.call(token, "deleteWebhook")

    def parse(self, channel: ChannelConfig, payload: dict[str, Any]) -> list[IncomingMessage]:
        callback = payload.get("callback_query")
        if callback:
            return self._parse_callback(channel, callback)
        message = payload.get("message")
        if not message or message.get("chat", {}).get("type") != "private":
            return []
        sender = message.get("from", {})
        if sender.get("is_bot"):
            return []
        text = message.get("text") or message.get("caption") or ""
        audio = message.get("voice") or message.get("audio")
        media = []
        if audio:
            media.append(
                Media(
                    file_id=audio["file_id"],
                    mime_type=audio.get("mime_type"),
                    size=audio.get("file_size"),
                )
            )
        if photo := _photo(message):
            media.append(photo)
        if text.startswith("/start"):
            text = "Здравствуйте"
        if not text and not media:
            kind = next((v for k, v in ATTACHMENTS.items() if k in message), None)
            if kind is None:
                return []
            text = f"[покупатель отправил {kind}]"
        return [
            IncomingMessage(
                channel_id=channel.id,
                external_id=str(payload["update_id"]),
                customer_external_id=str(message["chat"]["id"]),
                text=text,
                media=media,
                received_at=datetime.fromtimestamp(message["date"], UTC),
                customer_name=_full_name(sender),
            )
        ]

    def _parse_callback(
        self, channel: ChannelConfig, callback: dict[str, Any]
    ) -> list[IncomingMessage]:
        chat = callback.get("message", {}).get("chat", {})
        text = button_text(str(callback.get("data", "")))
        if chat.get("type") != "private" or text is None:
            return []
        return [
            IncomingMessage(
                channel_id=channel.id,
                external_id=f"{CALLBACK_PREFIX}{callback['id']}",
                customer_external_id=str(chat["id"]),
                text=text,
                received_at=datetime.now(UTC),
                customer_name=_full_name(callback.get("from", {})),
            )
        ]

    async def send(
        self, channel: ChannelConfig, customer_external_id: str, message: OutgoingMessage
    ) -> None:
        token = channel.credentials["token"]
        chunks = split_text(message.text, TEXT_LIMIT)
        for index, chunk in enumerate(chunks):
            extra = {}
            if message.buttons and index == len(chunks) - 1:
                extra["reply_markup"] = _keyboard(message.buttons)
            await self.call(token, "sendMessage", chat_id=customer_external_id, text=chunk, **extra)
        for card in message.cards:
            await self._send_card(token, customer_external_id, card)

    async def _send_card(self, token: str, chat_id: str, card: ProductCard) -> None:
        extra = {"reply_markup": _keyboard(card.buttons)} if card.buttons else {}
        caption = clip(card.caption, CAPTION_LIMIT)
        if card.photo or card.image_url:
            try:
                if card.photo:
                    await self._upload(token, chat_id, card.photo, caption, **extra)
                else:
                    await self.call(
                        token,
                        "sendPhoto",
                        chat_id=chat_id,
                        photo=card.image_url,
                        caption=caption,
                        **extra,
                    )
                return
            except TelegramApiError as exc:
                if exc.code != 400:
                    raise
        await self.call(
            token, "sendMessage", chat_id=chat_id, text=clip(card.caption, TEXT_LIMIT), **extra
        )

    async def _upload(
        self, token: str, chat_id: str, photo: bytes, caption: str, **extra: Any
    ) -> Any:
        response = await self.http.request(
            "POST",
            f"{API}/bot{token}/sendPhoto",
            data={
                "chat_id": chat_id,
                "caption": caption,
                **{key: json.dumps(value) for key, value in extra.items()},
            },
            files={"photo": ("photo.jpg", photo, "image/jpeg")},
        )
        return self._result(response)

    async def post_channel(self, channel: ChannelConfig, chat: str) -> PostChannel:
        token = channel.credentials["token"]
        info = await self.call(token, "getChat", chat_id=chat)
        if info.get("type") != "channel":
            raise TelegramApiError(400, "это не канал")
        me = await self.get_me(token)
        member = await self.call(token, "getChatMember", chat_id=info["id"], user_id=me["id"])
        can_post = member.get("status") == "creator" or (
            member.get("status") == "administrator" and bool(member.get("can_post_messages"))
        )
        username = info.get("username")
        title = str(info.get("title") or (f"@{username}" if username else info["id"]))
        return PostChannel(chat_id=str(info["id"]), title=title, can_post=can_post)

    async def post(
        self, channel: ChannelConfig, chat_id: str, text: str, photo: bytes | str | None
    ) -> str:
        """Пост с фото: подпись до 1024 знаков, длиннее — фото, затем текст. Отдаёт id сообщения."""
        token = channel.credentials["token"]
        caption = text if len(text) <= CAPTION_LIMIT else ""
        message_id = ""
        if isinstance(photo, bytes):
            uploaded = await self._upload(token, chat_id, photo, caption)
            message_id = str(uploaded["message_id"])
        elif photo:
            sent = await self.call(
                token, "sendPhoto", chat_id=chat_id, photo=photo, caption=caption
            )
            message_id = str(sent["message_id"])
        if photo and caption:
            return message_id
        for chunk in split_text(text, TEXT_LIMIT):
            sent = await self.call(token, "sendMessage", chat_id=chat_id, text=chunk)
            message_id = message_id or str(sent["message_id"])
        return message_id

    async def download(self, channel: ChannelConfig, media: Media) -> bytes:
        token = channel.credentials["token"]
        limit = MEDIA_LIMITS[media.kind]
        if media.size and media.size > limit:
            raise ChannelError("telegram: файл слишком большой")
        info = await self.call(token, "getFile", file_id=media.file_id)
        return await self.http.download(f"{API}/file/bot{token}/{info['file_path']}", limit=limit)

    async def typing(
        self, channel: ChannelConfig, customer_external_id: str, message_id: str | None = None
    ) -> None:
        await self.call(
            channel.credentials["token"],
            "sendChatAction",
            chat_id=customer_external_id,
            action="typing",
        )

    async def acknowledge(self, channel: ChannelConfig, message: IncomingMessage) -> None:
        if message.external_id.startswith(CALLBACK_PREFIX):
            await self.call(
                channel.credentials["token"],
                "answerCallbackQuery",
                callback_query_id=message.external_id.removeprefix(CALLBACK_PREFIX),
            )

    async def check(self, channel: ChannelConfig) -> CheckResult:
        try:
            me = await self.get_me(channel.credentials["token"])
        except TelegramApiError as exc:
            if exc.code == 401:
                return CheckResult(ok=False, error="Токен бота недействителен: выпустите новый.")
            return CheckResult(ok=False, error=str(exc))
        except ChannelError as exc:
            return CheckResult(ok=False, error=str(exc))
        return CheckResult(ok=True, display_name=f"@{me.get('username')}")
