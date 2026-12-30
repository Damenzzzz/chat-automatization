import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

from app.agent.prompt import ShopProfile, money
from app.catalog.normalize import sku_norm
from app.search.lang import WORD, detect_lang

NUMBER = r"\d{1,3}(?:[   ]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?"
AMOUNT = re.compile(
    rf"(?<![\w.,])(?P<num>{NUMBER})"
    r"(?:\s*(?P<thousand>тыс\.?|тысяч\w*|мың)|(?P<k>[кkК])(?![а-яёa-z]))?"
    r"(?:\s*(?P<cur>₸|тг\.?|тенге|теңге|kzt)"
    r"|\s*(?P<foreign>руб\w*|₽|\$|usd|долл\w*|€|eur\w*|сом\w*))?",
    re.IGNORECASE,
)
PRICE_WORDS = re.compile(
    r"стои|стоим|цен[аеуыо]|прайс|итого|всего|сумм|оплат|предоплат|доплат|скидк"
    r"|баға|тұрады|барлығы|төле",
    re.IGNORECASE,
)
UNIT_AFTER = re.compile(
    r"\s*-?(?!(?:за|и|или|а|но|с|со|плюс|минус|без|итого|вместо)\b)[a-zа-яёәғқңөұүһі]",
    re.IGNORECASE,
)
WORD_AMOUNT = re.compile(
    r"\b[а-яёәғқңөұүһі]*(?:тысяч\w*|миллион\w*|сот|сти|ста|мың|жүз)\s+(?:₸|тг\b|тенге|теңге)",
    re.IGNORECASE,
)
BUDGET_WORDS = re.compile(
    r"бюджет|предел|не дороже|не более|максимум|дешевле|до\s+\d|ваш\w*\s+сумм"
    r"|дейін|ішінде|аспайтын|қаражат",
    re.IGNORECASE,
)
# «Для заказа на 15 000 ₸ Kaspi Red не подойдёт»: сумма из вопроса, а не цена магазина.
ORDER_BEFORE = re.compile(
    r"(?:заказ|покупк)\w*\s+(?:на|в|за|стоимостью|суммой)\s+(?:сумму\s+)?$", re.IGNORECASE
)
ORDER_AFTER = re.compile(r"\s*(?:₸|тг|тенге|теңге)?\w*\s*(?:тапсырыс|сомаға)", re.IGNORECASE)
DENIED_BEFORE = re.compile(r"\bне\s+(?:за\s+|по\s+)?$", re.IGNORECASE)
DENIED_AFTER = re.compile(
    r"\s*(?:не\s+(?:могу|можем|сможем|смогу|получится|отда\w+|прода\w+)|емес)", re.IGNORECASE
)
AGREES = (
    r"(?:отда|прода|сдела|оформ|уступ|можно|можем|могу|готов"
    r"|ваш|берите|забирайте|договор|согласн)\w*"
)
CLAUSE = re.compile(r"[,;:—–]")
NONE_BEFORE = re.compile(r"\b(?:за|по)\s+$", re.IGNORECASE)
NONE_AFTER = re.compile(
    rf"(?![^,;:—–]*\b{AGREES})(?:\s+[^\s,;:—–]+){{0,7}}?\s+"
    r"(?:нет|не\s+найд\w+|не\s+бывает|отсутству\w+|жоқ)\b",
    re.IGNORECASE,
)
SAYS_YES = re.compile(rf"\b{AGREES}", re.IGNORECASE)
MINIMUM = re.compile(r"миним|кемінде|ең аз", re.IGNORECASE)
# «3 дня», «256 ГБ», «42 размер» — не количество товара: на них цену не умножают.
NOT_A_COUNT = (
    r"(?:дн|день|дня|дней|сут|час|ч\b|мин|сек|недел|мес|лет|год|күн|сағ|ай\b|апта|жыл"
    r"|мм|см|гб|тб|мб|gb|tb|mb|вт|квт|мп|гц|мач|ма\b|дюйм|класс|размер|этаж|раз\b"
    r"|тг|тенге|теңге|kzt|руб|тыс|мың|[кk]\b)"
)
QUANTITY = re.compile(
    r"[x×х]\s*(?P<a>\d+)\b"
    r"|(?<![\w.,:/-])(?P<b>\d+(?:[.,]\d+)?)\s*"
    rf"(?:[x×]\s|(?!{NOT_A_COUNT})(?P<unit>[a-zа-яёәғқңөұүһі]+))",
    re.IGNORECASE,
)
GRAMS = re.compile(r"г|гр|грамм\w*", re.IGNORECASE)
HALF = re.compile(
    r"\bпол(?:кило\w*|литра|\s*-?\s*(?:кг|кило\w*|литра|л)\b)|\bполовин\w+|\bжарты\b", re.IGNORECASE
)
NOISE = re.compile(
    r"\+?[78][\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}"
    r"|\d{1,2}:\d{2}"
    r"|\d+(?:[.,]\d+)?\s*%"
    r"|\d{1,2}\.\d{1,2}\.\d{2,4}"
)
PHONE = re.compile(
    r"\+?[78][\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}"
    r"|\b\d{3}[\s-]\d{2}[\s-]\d{2}\b"
)
DOMAINS = "kz|ru|com|app|me|shop|store|net|org"
URL = re.compile(
    r"(?:https?://|www\.)[^\s,;)»\"]+"
    rf"|\b[\w-]+\.(?:{DOMAINS})\b(?:/[^\s,;)»\"]*)?",
    re.IGNORECASE,
)
STOCK_WORDS = r"в наличии|наличии|осталось|остаток|осталась|остался|қалды|бар"
STOCK = re.compile(
    rf"(?:{STOCK_WORDS})\D{{0,12}}?(?P<a>\d+)\s*(?:шт|штук|дана)"
    rf"|(?P<b>\d+)\s*(?:шт\.?|штук\w*|дана)\s*(?:{STOCK_WORDS})",
    re.IGNORECASE,
)
TOPICS = {
    "возврат и обмен": re.compile(r"возврат|вернуть|верн[её]м|обмен|қайтар|ауыстыр", re.I),
    "скидки и акции": re.compile(r"скидк|акци[яиюй]|промокод|жеңілдік", re.I),
    "гарантию": re.compile(r"гаранти|кепілдік", re.I),
    "рассрочку": re.compile(r"рассрочк|кредит|бөліп төле", re.I),
}
PERCENT = re.compile(r"(?<![\w.,])(?P<num>\d+(?:[.,]\d+)?)\s*(?:%|процент\w*|пайыз\w*)", re.I)
DISCOUNT = re.compile(r"скидк|дешевле|жеңілдік|арзан", re.I)
NO_PERCENT = "процента «{}» нет в правилах магазина: не обещай его"
REFUSAL = re.compile(
    r"не\s+(?:можем|могу|сможем|смогу|делаем|даём|даем|предусмотрен\w*|действу\w+|предоставля\w+)"
    r"|к сожалению|мүмкін емес|қарастырылмаған|өкінішке|бере алмай|жасай алмай",
    re.I,
)
# Покупатель назвал модель, которой нет: «Galaxy S24 у нас нет» — не выдуманный артикул.
ABSENT = re.compile(
    r"\bнет\s+в\s+(?:наличии|каталоге|продаже|ассортименте)|\bнет\s*(?:[,.;]|$)"
    r"|не\s+(?:найден\w*|нашл\w+|нашёл|продаём|продаем)|отсутству\w+|к сожалению"
    r"|жоқ|табылмады|өкінішке",
    re.I,
)
DEFER = re.compile(r"уточн|менеджер|нақтыла|узна[юе]", re.I)
NO_TERMS = "в данных магазина нет условий про"
PROMISE = re.compile(
    r"уточн\w*[^.!?\n]{0,40}менеджер"
    r"|менеджер\w*[^.!?\n]{0,30}(подключ|свяж|ответ|напиш|перезвон)"
    r"|передал\w*[^.!?\n]{0,30}менеджер"
    r"|менеджер\w*[^.!?\n]{0,30}(нақтыла|жауап|хабарлас|қосыл)",
    re.IGNORECASE,
)


CLOCK_TIME = re.compile(r"(?<![\d.:])(?P<h>[01]?\d|2[0-3]):(?P<m>[0-5]\d)(?![\d:])")
RU_HOUR = re.compile(r"\b(?:в|к|на|с|до|после)\s+(?P<h>\d{1,2})(?![\d:.])\s*(?:ч\b|ч\.|час)", re.I)
KK_NUMBERS = {
    "он бір": 11,
    "он екі": 12,
    "бір": 1,
    "екі": 2,
    "үш": 3,
    "төрт": 4,
    "бес": 5,
    "алты": 6,
    "жеті": 7,
    "сегіз": 8,
    "тоғыз": 9,
    "он": 10,
}
KK_HOUR = re.compile(
    r"сағат\s+(?P<h>\d{1,2}(?![\d:.])|"
    + "|".join(word.replace(" ", r"\s+") for word in KK_NUMBERS)
    + ")",
    re.I,
)
BARE_HOUR = re.compile(r"(?<![\d.,:])(?:[01]?\d|2[0-3])(?![\d:.,]*\d)")
SPAN = re.compile(r"\b(?:с|от)\s+(?P<a>\d{1,2})\s+до\s+(?P<b>\d{1,2})\b", re.I)
BUSY_WORDS = re.compile(
    r"занят|нет\b|не могу|недоступ|не получится|бос емес|жоқ|бос орын жоқ", re.I
)
NO_TIME = "время «{}» не из свободного времени find_slots: предложи только время из него"


def clock_mentions(text: str) -> list[tuple[str, int, int | None]]:
    found: list[tuple[str, int, int | None]] = []
    for m in CLOCK_TIME.finditer(text):
        found.append((m.group(0), int(m["h"]), int(m["m"])))
    for m in RU_HOUR.finditer(text):
        found.append((m.group(0), int(m["h"]), None))
    for m in KK_HOUR.finditer(text):
        word = " ".join(m["h"].lower().split())
        found.append((m.group(0), int(word) if word.isdigit() else KK_NUMBERS[word], None))
    return found


def known_times(text: str) -> set[tuple[int, int]]:
    times = {(h, mm or 0) for _, h, mm in clock_mentions(text)}
    for m in SPAN.finditer(text):
        times |= {(int(m["a"]), 0), (int(m["b"]), 0)}
    return times


def asked_times(text: str) -> set[tuple[int, int]]:
    """О каком времени спросил покупатель: «в 12», «12-ге». Годится только для отказа."""
    return known_times(text) | {(int(m.group()), 0) for m in BARE_HOUR.finditer(text)}


def same_time(hour: int, minute: int | None, known: tuple[int, int]) -> bool:
    if minute is None:
        return known[1] == 0 and hour % 12 == known[0] % 12
    return minute == known[1] and (hour == known[0] or (hour <= 12 and hour % 12 == known[0] % 12))


def check_times(
    reply: str, context: list[dict[str, Any]], profile: ShopProfile, customer_text: str
) -> list[str]:
    """Время записи — только из find_slots и записей; часы работы — из профиля и базы знаний."""
    allowed = known_times(sources_text(context, profile))
    for item in context:
        if item.get("type") in ("slot", "appointment"):
            allowed |= known_times(" ".join(str(item.get(k) or "") for k in ("time", "end")))
    asked = asked_times(customer_text)
    errors = []
    for sentence in SENTENCE.split(reply):
        refused = bool(BUSY_WORDS.search(sentence))
        for text, hour, minute in clock_mentions(sentence):
            pool = allowed | asked if refused else allowed
            if not any(same_time(hour, minute, known) for known in pool):
                errors.append(NO_TIME.format(text.strip()))
    return errors


def promises_manager(reply: str) -> bool:
    """Бот пообещал, что дальше ответит человек: тогда диалог должен уйти менеджеру."""
    return bool(PROMISE.search(reply))


KK_CHECK_WORDS = 6
WELL_KNOWN = frozenset({"kaspi.kz"})
SENTENCE = re.compile(r"[!?\n]+|\.\s+(?=[A-ZА-ЯЁӘҒҚҢӨҰҮҺІ])")
SKU_LIKE = re.compile(r"(?<![\w-])[A-Za-zА-ЯЁа-яё]{1,5}-?\d{2,}[A-Za-z0-9-]*(?![\w-])")
MAX_TERMS = 3
MAX_BASE = 40
MAX_LINES = 20
MAX_COUNT = 1000
MIN_TERM = 100


@dataclass
class Amount:
    value: int
    text: str
    foreign: bool = False
    sentence: str = ""


@dataclass
class CheckResult:
    amounts: list[int] = field(default_factory=list)
    skus: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors


def _value(match: re.Match[str]) -> int:
    raw = re.sub(r"[   ]", "", match["num"]).replace(",", ".")
    value = float(raw)
    if match["thousand"] or match["k"]:
        value *= 1000
    return round(value)


def numbers(text: str) -> set[int]:
    return {_value(m) for m in AMOUNT.finditer(NOISE.sub(" ", text))}


def _counts_as_amount(sentence: str, m: re.Match[str], value: int, priced: bool) -> bool:
    """Число без валюты: деньги, если стоит в предложении о цене или похоже на цену."""
    if m["num"].startswith("0") or UNIT_AFTER.match(sentence, m.end()):
        return False
    if sentence[: m.start()].rstrip().endswith(("№", "#")):
        return False
    if priced and value >= 100:
        return True
    return value >= 1000 and not 1900 <= value <= 2100


def amounts(text: str) -> list[Amount]:
    found: list[Amount] = []
    for sentence in SENTENCE.split(SKU_LIKE.sub(" ", NOISE.sub(" ", text))):
        matches = list(AMOUNT.finditer(sentence))
        marked = [m for m in matches if m["cur"] or m["foreign"] or m["thousand"] or m["k"]]
        priced = bool(PRICE_WORDS.search(sentence))
        for m in matches:
            value = _value(m)
            if marked:
                take = m in marked or (value >= 1000 and not UNIT_AFTER.match(sentence, m.end()))
            else:
                take = _counts_as_amount(sentence, m, value, priced)
            if take:
                found.append(Amount(value, m.group(0).strip(), bool(m["foreign"]), sentence))
    return found


def _sums(terms: Iterable[int]) -> set[int]:
    values = sorted({v for v in terms if v > 0})
    allowed = set(values)
    layer = set(values)
    for _ in range(MAX_TERMS - 1):
        layer = {a + b for a in layer for b in values}
        allowed |= layer
    return allowed


@dataclass
class Allowed:
    """Откуда суммы: цены и правила складываются, числа из описания и бюджет — нет."""

    prices: set[int] = field(default_factory=set)
    rules: set[int] = field(default_factory=set)
    single: set[int] = field(default_factory=set)
    budget: set[int] = field(default_factory=set)

    def sums(self, lines: set[int]) -> set[int]:
        """Цены, итоги заявок и «цена × количество» плюс числа правил, до трёх слагаемых.

        Каждое число разрешено и само по себе: длинный список тарифов в базе знаний
        не должен вытеснять цену товара."""
        fees = sorted(v for v in self.rules - self.prices if v >= MIN_TERM)
        terms = [*sorted(self.prices), *fees][:MAX_BASE] + sorted(lines - self.prices)[:MAX_LINES]
        return self.prices | self.rules | self.single | lines | _sums(terms)


def allowed_amounts(
    context: list[dict[str, Any]], profile: ShopProfile, customer_text: str, slots: dict[str, Any]
) -> Allowed:
    allowed = Allowed()
    for item in context:
        if item.get("type") == "product":
            if item.get("price") is not None:
                allowed.prices.add(int(item["price"]))
            details = f"{item.get('attributes') or ''} {item.get('description') or ''}"
            allowed.single |= numbers(details)
        elif item.get("type") == "lead" and item.get("total_kzt") is not None:
            allowed.prices.add(int(item["total_kzt"]))
        elif item.get("type") == "kb":
            allowed.rules |= numbers(str(item.get("text", "")))
    profile_text = " ".join(
        [profile.tone or "", profile.greeting or "", *map(str, profile.rules.values())]
    )
    allowed.rules |= numbers(profile_text)
    allowed.budget |= numbers(customer_text)
    if slots.get("budget_max"):
        allowed.budget.add(int(slots["budget_max"]))
    return allowed


def _about_order(amount: Amount) -> bool:
    before, _, after = amount.sentence.partition(amount.text)
    if MINIMUM.search(amount.sentence):
        return False
    return bool(ORDER_BEFORE.search(before) or ORDER_AFTER.match(after))


def _denied(amount: Amount) -> bool:
    """«Стоит 52 000 ₸, а не 5 000 ₸», «за 8 000 ₸ не отдадим», «за 5 000 ₸ букетов нет»:
    отрицание стоит вплотную к сумме или замыкает ту же часть предложения."""
    before, _, after = amount.sentence.partition(amount.text)
    if DENIED_BEFORE.search(before) or DENIED_AFTER.match(after):
        return True
    clause = CLAUSE.split(before)[-1]
    if SAYS_YES.search(clause):
        return False
    return bool(NONE_BEFORE.search(clause) and NONE_AFTER.match(after))


def _is_allowed(amount: Amount, allowed: Allowed, sums: set[int], only_rules: bool) -> bool:
    """Число покупателя можно повторить как бюджет, в отказе или, в ответе по правилам,
    как сумму заказа."""
    if amount.value in sums:
        return True
    if amount.value not in allowed.budget:
        return False
    if BUDGET_WORDS.search(amount.sentence) or _denied(amount):
        return True
    return only_rules and _about_order(amount)


def quantities(text: str) -> set[float]:
    """Сколько единиц товара названо: «3 шт», «20 мешков», «1,5 кг», «300 г», «полкило»."""
    found: set[float] = {0.5} if HALF.search(text) else set()
    for m in QUANTITY.finditer(NOISE.sub(" ", text)):
        value = float((m["a"] or m["b"]).replace(",", "."))
        found.add(value / 1000 if m["unit"] and GRAMS.fullmatch(m["unit"]) else value)
    return found


def phones(text: str) -> set[str]:
    return {re.sub(r"\D", "", m)[-7:] for m in PHONE.findall(text)}


def urls(text: str) -> set[str]:
    return {_url_key(m) for m in URL.findall(text)}


def _url_key(value: str) -> str:
    key = re.sub(r"^(?:https?://)?(?:www\.)?", "", value.lower())
    return key.rstrip(".!?/")


def sources_text(
    context: list[dict[str, Any]], profile: ShopProfile, customer_text: str = ""
) -> str:
    parts = [
        profile.tone or "",
        profile.greeting or "",
        *map(str, profile.rules.values()),
        customer_text,
    ]
    for item in context:
        if item.get("type") == "kb":
            parts += [str(item.get("title") or ""), str(item.get("text") or "")]
        elif item.get("type") == "product":
            parts += [str(item.get("description") or ""), str(item.get("attributes") or "")]
    return "\n".join(parts)


def rules_text(context: list[dict[str, Any]], profile: ShopProfile) -> str:
    kb = [
        f"{item.get('title') or ''} {item.get('text') or ''}"
        for item in context
        if item.get("type") == "kb"
    ]
    return "\n".join(
        [profile.tone or "", profile.greeting or "", *map(str, profile.rules.values()), *kb]
    )


def shop_text(context: list[dict[str, Any]], profile: ShopProfile) -> str:
    names = [str(item.get("name") or "") for item in context if item.get("type") == "product"]
    return "\n".join([sources_text(context, profile), *names])


def codes(text: str) -> set[str | None]:
    """Обозначения, похожие на артикул: «Galaxy A55» и «цемент М500» из названий — не артикулы."""
    return {sku_norm(token) for token in SKU_LIKE.findall(text)}


def percents(text: str) -> set[float]:
    return {float(m["num"].replace(",", ".")) for m in PERCENT.finditer(text)}


def check_percents(
    reply: str, context: list[dict[str, Any]], profile: ShopProfile, customer_text: str
) -> list[str]:
    """Процент скидки или предоплаты — только из данных магазина; чужой — лишь в отказе."""
    known, asked = percents(shop_text(context, profile)), percents(customer_text)
    errors = []
    for sentence in SENTENCE.split(reply):
        refused = bool(REFUSAL.search(sentence))
        for match in PERCENT.finditer(sentence):
            value = float(match["num"].replace(",", "."))
            if value not in known and not (refused and value in asked):
                errors.append(f"{NO_PERCENT.format(match.group(0).strip())}")
    return errors


def check_facts(
    reply: str,
    context: list[dict[str, Any]],
    profile: ShopProfile,
    customer_text: str,
    lang: str | None,
) -> list[str]:
    errors: list[str] = []
    source = sources_text(context, profile, customer_text)
    known_phones = phones(source)
    for match in PHONE.finditer(reply):
        if re.sub(r"\D", "", match.group(0))[-7:] not in known_phones:
            errors.append(f"телефона «{match.group(0).strip()}» нет в данных магазина")
    known_urls = urls(source) | WELL_KNOWN
    for match in URL.finditer(reply):
        key = _url_key(match.group(0))
        if not any(key == k or key.startswith(k + "/") or k.startswith(key) for k in known_urls):
            errors.append(f"ссылки «{match.group(0)}» нет в данных магазина")
    stocks = {
        int(item["stock"])
        for item in context
        if item.get("type") == "product" and item.get("stock") is not None
    }
    names = " ".join(str(item.get("name") or "") for item in context)
    allowed = stocks | numbers(names) | numbers(source)
    for match in STOCK.finditer(reply):
        value = int(match["a"] or match["b"])
        if value not in allowed:
            errors.append(f"остаток «{match.group(0)}» не совпадает с каталогом")
    shop_data = sources_text(context, profile)
    if not DEFER.search(reply):
        for topic, pattern in TOPICS.items():
            if pattern.search(reply) and not pattern.search(shop_data):
                errors.append(f"{NO_TERMS} {topic}: не придумывай, предложи уточнить у менеджера")
    errors += check_percents(reply, context, profile, customer_text)
    if profile.booking:
        errors += check_times(reply, context, profile, customer_text)
    words = WORD.findall(reply)
    kk_shop = "kk" in profile.languages
    if lang == "kk" and kk_shop and len(words) >= KK_CHECK_WORDS and detect_lang(reply) == "ru":
        errors.append("покупатель пишет по-казахски, а ответ на русском")
    return errors


def discounted(values: set[int], rules: str) -> set[int]:
    """Доля цены по проценту из правил магазина или базы знаний; цена за вычетом доли —
    только если правило говорит о скидке, а не о предоплате."""
    found: set[int] = set()
    for sentence in SENTENCE.split(rules):
        off = bool(DISCOUNT.search(sentence))
        for percent in percents(sentence):
            if 0 < percent < 100:
                found |= {round(v * percent / 100) for v in values}
                if off:
                    found |= {round(v * (100 - percent) / 100) for v in values}
    return found


def counts(reply: str, customer_text: str, earlier: Iterable[str] = ()) -> set[float]:
    """Количество — из ответа («20 мешков») и из слов покупателя, в том числе прошлых."""
    asked = " ".join([customer_text, *earlier])
    found = quantities(reply) | quantities(asked) | {float(n) for n in numbers(asked)}
    return {n for n in found if 0 < n < MAX_COUNT and n != 1}


def check_reply(
    reply: str,
    context: list[dict[str, Any]],
    profile: ShopProfile,
    customer_text: str = "",
    slots: dict[str, Any] | None = None,
    lang: str | None = None,
    earlier: Iterable[str] = (),
) -> CheckResult:
    """earlier — прошлые сообщения покупателя в этой сессии: из них берётся только количество."""
    result = CheckResult()
    if not reply.strip():
        result.errors.append("ответ пустой")
        return result
    for item in context:
        if item.get("type") == "lead":
            reply = reply.replace(str(item.get("number") or "\0"), " ")
    sources = allowed_amounts(context, profile, customer_text, slots or {})
    prices = {int(i["price"]) for i in context if i.get("type") == "product" and i.get("price")}
    lines = {
        round(price * count) for price in prices for count in counts(reply, customer_text, earlier)
    }
    allowed = sources.sums(lines) | discounted(prices | lines, rules_text(context, profile))
    only_rules = bool(context) and all(
        item.get("type") == "kb" or "placed" in item for item in context
    )
    for amount in amounts(reply):
        result.amounts.append(amount.value)
        if amount.foreign:
            result.errors.append(f"сумма «{amount.text}» не в тенге: цены магазина только в ₸")
        elif not _is_allowed(amount, sources, allowed, only_rules):
            result.errors.append(
                f"сумма «{amount.text}» ({money(amount.value)}) не совпадает с ценами товаров"
                " и правилами магазина"
            )
    for match in WORD_AMOUNT.finditer(reply):
        result.errors.append(f"сумма прописью «{match.group(0)}»: пиши цену цифрами из каталога")
    known = {item.get("sku_norm") for item in context if item.get("type") == "product"}
    known |= {sku_norm(str(item["number"])) for item in context if item.get("number")}
    named = codes(shop_text(context, profile))
    asked = codes(customer_text)
    for sentence in SENTENCE.split(reply):
        for token in SKU_LIKE.findall(sentence):
            code = sku_norm(token)
            result.skus.append(code or token)
            refused = code in asked and bool(ABSENT.search(sentence))
            if code not in known and code not in named and not refused:
                result.errors.append(f"артикула «{token}» нет среди найденных товаров")
    result.errors += check_facts(reply, context, profile, customer_text, lang)
    return result
