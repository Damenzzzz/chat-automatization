import re

BIN_WEIGHTS = (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11)
BIN_WEIGHTS_SECOND = (3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2)
IBAN_KZ = re.compile(r"^KZ\d{2}[0-9A-Z]{16}$")
BIK = re.compile(r"^[A-Z0-9]{8}([A-Z0-9]{3})?$")


def valid_bin(value: str) -> bool:
    """БИН и ИИН: 12 цифр, последняя — контрольная (вес 1..11, при 10 — 3..11,1,2)."""
    if not re.fullmatch(r"\d{12}", value) or value == "0" * 12:
        return False
    digits = [int(char) for char in value]
    check = sum(d * w for d, w in zip(digits, BIN_WEIGHTS, strict=False)) % 11
    if check == 10:
        check = sum(d * w for d, w in zip(digits, BIN_WEIGHTS_SECOND, strict=False)) % 11
        if check == 10:
            return False
    return check == digits[11]


def compact(value: str) -> str:
    return re.sub(r"\s+", "", value).upper()


def valid_iban(value: str) -> bool:
    """ИИК в Казахстане — IBAN из 20 знаков, проверка по модулю 97."""
    if not IBAN_KZ.fullmatch(value):
        return False
    moved = value[4:] + value[:4]
    number = "".join(str(int(char, 36)) for char in moved)
    return int(number) % 97 == 1


def valid_bik(value: str) -> bool:
    return bool(BIK.fullmatch(value))
