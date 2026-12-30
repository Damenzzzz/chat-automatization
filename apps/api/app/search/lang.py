import re
from typing import Literal

Lang = Literal["ru", "kk", "mixed"]

WORD = re.compile(r"[а-яёәғқңөұүһі]+", re.IGNORECASE)
KK_LETTERS = set("әғқңөұүһі")
KK_WORDS = {
    "бар",
    "ма",
    "ме",
    "ба",
    "бе",
    "па",
    "пе",
    "жоқ",
    "және",
    "мен",
    "бір",
    "екі",
    "үш",
    "қанша",
    "қай",
    "керек",
    "бағасы",
    "тұрады",
    "сатасыз",
    "ба?",
    "гүл",
    "гүлдер",
    "шоқ",
    "сәлем",
    "рахмет",
    "иә",
    "жеткізу",
    "жеткізесіз",
    "анама",
    "апама",
    "сыйлық",
    "қызыл",
    "ақ",
    "сары",
    "көк",
    "үшін",
    "дейін",
    "арзан",
    "қымбат",
    "бүгін",
    "ертең",
    "раушан",
}


def _is_kk(word: str) -> bool:
    return bool(KK_LETTERS & set(word)) or word in KK_WORDS


def detect_lang(text: str) -> Lang | None:
    words = [w.lower() for w in WORD.findall(text)]
    if not words:
        return None
    kk = sum(_is_kk(w) for w in words)
    if kk == 0:
        return "ru"
    if kk == len(words) or kk / len(words) >= 0.6:
        return "kk"
    return "mixed"


# Слова самого вопроса. Русское название товара в казахском вопросе языка не меняет, и наоборот.
KK_QUESTION = {
    *("ма", "ме", "ба", "бе", "па", "пе", "қанша", "қандай", "қай", "қайда", "қашан", "қалай"),
    *("қазір", "керек", "тұрады", "бағасы", "болады", "бола", "жоқ", "маған", "сізде", "сіздерде"),
    *("беріңіз", "сатасыз", "істейді", "істейсіз", "жеткізесіз", "және", "үшін", "дейін"),
}
RU_QUESTION = {
    *("есть", "сколько", "стоит", "стоят", "стоимость", "цена", "какой", "какая", "какие", "каких"),
    *("мне", "нужен", "нужна", "нужно", "нужны", "можно", "ли", "хочу", "где", "когда", "как"),
    *("наличии", "вас", "у", "в", "на", "и", "до", "за", "для", "по", "с", "или", "что", "это"),
}


def question_lang(text: str) -> Lang | None:
    """Язык вопроса по служебным словам; `None` — по ним не понять, решает модель."""
    words = {w.lower() for w in WORD.findall(text)}
    kk, ru = bool(words & KK_QUESTION), bool(words & RU_QUESTION)
    if kk == ru:
        return None
    return "kk" if kk else "ru"


def catalog_lang(names: list[str]) -> Lang | None:
    """На каком языке ведётся каталог: по названиям товаров."""
    return detect_lang(" ".join(names))
