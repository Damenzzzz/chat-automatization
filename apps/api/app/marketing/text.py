import re

OPT_OUT_FOOTER_RU = "Не хотите получать такие сообщения — напишите СТОП"
OPT_OUT_FOOTER_KK = "Мұндай хабарламаларды алғыңыз келмесе — ТОҚТА деп жазыңыз"

NAME_TOKEN = re.compile(r"\{имя\}", re.IGNORECASE)
LEADING_NAME = re.compile(r"(^|[\n.!?]\s*)\{имя\}\s*,\s*(\S)", re.IGNORECASE)
SURROUNDED_NAME = re.compile(r",\s*\{имя\}\s*,", re.IGNORECASE)
TRAILING_COMMA_NAME = re.compile(r",\s*\{имя\}(?=\s*[!?.:;,\n]|$)", re.IGNORECASE)
SPACE_BEFORE_PUNCT = re.compile(r"[ \t]+([!?,.:;])")
MULTI_SPACE = re.compile(r"[ \t]{2,}")


def footer_for(campaign_lang: str, customer_lang: str | None = None) -> str:
    if customer_lang == "kk" or campaign_lang == "kk":
        return OPT_OUT_FOOTER_KK
    return OPT_OUT_FOOTER_RU


def render_body(template: str, customer_name: str | None) -> str:
    name = " ".join((customer_name or "").split())
    if name:
        return NAME_TOKEN.sub(lambda _: name, template).strip()

    text = LEADING_NAME.sub(lambda m: f"{m.group(1)}{m.group(2).upper()}", template)
    text = SURROUNDED_NAME.sub(",", text)
    text = TRAILING_COMMA_NAME.sub("", text)
    text = NAME_TOKEN.sub("", text)
    text = SPACE_BEFORE_PUNCT.sub(r"\1", text)
    lines = [MULTI_SPACE.sub(" ", line).strip() for line in text.splitlines()]
    return "\n".join(lines).strip()


def render_campaign_message(
    template: str,
    customer_name: str | None,
    *,
    campaign_lang: str = "ru",
    customer_lang: str | None = None,
) -> str:
    body = render_body(template, customer_name)
    footer = footer_for(campaign_lang, customer_lang)
    if footer.casefold() in body.casefold():
        return body
    return f"{body}\n\n{footer}" if body else footer
