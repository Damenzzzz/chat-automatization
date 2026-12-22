import uuid
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

MARGIN_MAX = Decimal("95")


@dataclass(frozen=True)
class CalcLine:
    name: str
    quantity: Decimal
    unit_cost_kzt: int
    unit: str = "шт."
    spec: str | None = None
    product_id: uuid.UUID | None = None


@dataclass(frozen=True)
class Calc:
    lines: tuple[CalcLine, ...]
    delivery_kzt: int = 0
    taxes_kzt: int = 0
    other_kzt: int = 0
    margin_percent: Decimal = Decimal(0)


@dataclass(frozen=True)
class LineResult:
    cost_kzt: int
    offer_kzt: int
    unit_price: Decimal


@dataclass(frozen=True)
class CalcResult:
    goods_kzt: int
    cost_kzt: int
    offer_kzt: int
    profit_kzt: int
    reserve_kzt: int | None
    over_amount: bool
    lines: tuple[LineResult, ...]


def ceil_div(numerator: int, denominator: int) -> int:
    return -(-numerator // denominator)


def line_cost(line: CalcLine) -> int:
    milli = int(line.quantity * 1000)
    return ceil_div(milli * line.unit_cost_kzt, 1000)


def offer_price(cost: int, margin_percent: Decimal) -> int:
    """Маржа считается от цены предложения: прибыль / цена ≈ margin_percent."""
    basis = int(margin_percent * 100)
    return ceil_div(cost * 10_000, 10_000 - basis)


def spread(total: int, weights: list[int]) -> list[int]:
    if not weights:
        return []
    base = sum(weights)
    if base == 0:
        parts = [total // len(weights)] * len(weights)
    else:
        parts = [total * weight // base for weight in weights]
    rest = total - sum(parts)
    biggest = max(range(len(weights)), key=lambda index: (weights[index], -index))
    parts[biggest] += rest
    return parts


def compute(calc: Calc, amount_kzt: int | None) -> CalcResult:
    costs = [line_cost(line) for line in calc.lines]
    goods = sum(costs)
    cost = goods + calc.delivery_kzt + calc.taxes_kzt + calc.other_kzt
    offer = offer_price(cost, calc.margin_percent)
    shares = spread(offer, costs)
    lines = tuple(
        LineResult(
            cost_kzt=line_cost_kzt,
            offer_kzt=share,
            unit_price=(Decimal(share) / line.quantity).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            if line.quantity > 0
            else Decimal(0),
        )
        for line, line_cost_kzt, share in zip(calc.lines, costs, shares, strict=True)
    )
    reserve = None if amount_kzt is None else amount_kzt - offer
    return CalcResult(
        goods_kzt=goods,
        cost_kzt=cost,
        offer_kzt=offer,
        profit_kzt=offer - cost,
        reserve_kzt=reserve,
        over_amount=reserve is not None and reserve < 0,
        lines=lines,
    )


def calc_to_json(calc: Calc) -> dict[str, Any]:
    return {
        "lines": [
            {
                "name": line.name,
                "quantity": str(line.quantity),
                "unit_cost_kzt": line.unit_cost_kzt,
                "unit": line.unit,
                "spec": line.spec,
                "product_id": str(line.product_id) if line.product_id else None,
            }
            for line in calc.lines
        ],
        "delivery_kzt": calc.delivery_kzt,
        "taxes_kzt": calc.taxes_kzt,
        "other_kzt": calc.other_kzt,
        "margin_percent": str(calc.margin_percent),
    }


def calc_from_json(raw: dict[str, Any]) -> Calc:
    lines = tuple(
        CalcLine(
            name=str(item["name"]),
            quantity=Decimal(str(item["quantity"])),
            unit_cost_kzt=int(item["unit_cost_kzt"]),
            unit=str(item.get("unit") or "шт."),
            spec=item.get("spec"),
            product_id=uuid.UUID(item["product_id"]) if item.get("product_id") else None,
        )
        for item in raw.get("lines") or []
    )
    return Calc(
        lines=lines,
        delivery_kzt=int(raw.get("delivery_kzt") or 0),
        taxes_kzt=int(raw.get("taxes_kzt") or 0),
        other_kzt=int(raw.get("other_kzt") or 0),
        margin_percent=Decimal(str(raw.get("margin_percent") or "0")),
    )
