from typing import ClassVar

from pydantic import BaseModel

from app.chains.base import Chain


class TenderWonSettings(BaseModel):
    telegram: bool = True


class TenderWon(Chain[TenderWonSettings]):
    kind = "tender_won"
    title = "Лот выигран"
    when = "Лот в закупках переведён в «Выиграли»"
    then = (
        "Задача вам: подготовить поставку по лоту",
        "Сообщение в Telegram, если он привязан",
    )
    events = frozenset({"tender.won"})
    steps: ClassVar[dict[str, str]] = {"task": "Подготовить поставку"}
    default_enabled = True
    settings_model = TenderWonSettings
