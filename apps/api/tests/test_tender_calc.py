from decimal import Decimal

from app.tenders.calc import Calc, CalcLine, compute, offer_price, spread
from app.tenders.requisites import valid_bin, valid_iban


def test_calc_rounds_up_to_whole_tenge() -> None:
    calc = Calc(
        lines=(
            CalcLine(name="А", quantity=Decimal("10"), unit_cost_kzt=1500),
            CalcLine(name="Б", quantity=Decimal("2.5"), unit_cost_kzt=101),
        ),
        delivery_kzt=3000,
        taxes_kzt=1000,
        other_kzt=500,
        margin_percent=Decimal("20"),
    )
    result = compute(calc, 25_000)
    assert [line.cost_kzt for line in result.lines] == [15_000, 253]
    assert result.goods_kzt == 15_253
    assert result.cost_kzt == 19_753
    assert result.offer_kzt == 24_692
    assert result.profit_kzt == 24_692 - 19_753
    assert result.reserve_kzt == 308 and result.over_amount is False
    assert sum(line.offer_kzt for line in result.lines) == result.offer_kzt

    over = compute(calc, 20_000)
    assert over.over_amount is True and over.reserve_kzt == -4_692
    assert compute(calc, None).reserve_kzt is None


def test_margin_is_share_of_offer_price() -> None:
    assert offer_price(80, Decimal("20")) == 100
    assert offer_price(0, Decimal("50")) == 0
    assert offer_price(1000, Decimal("0")) == 1000
    assert offer_price(1, Decimal("33.33")) == 2


def test_spread_keeps_total() -> None:
    assert spread(100, [1, 1, 1]) == [34, 33, 33]
    assert spread(11, [0, 0]) == [6, 5]
    assert spread(7, []) == []


def test_bin_and_iban_checks() -> None:
    assert valid_bin("971240001315") and valid_bin("940140000385")
    assert not valid_bin("971240001316")
    assert not valid_bin("000000000000")
    assert not valid_bin("12345")
    assert valid_iban("KZ86125KZT5004100100")
    assert not valid_iban("KZ87125KZT5004100100")
