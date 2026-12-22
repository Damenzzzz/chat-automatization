import io
import re
import zipfile
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Literal
from xml.sax.saxutils import escape

from fpdf import FPDF
from fpdf.enums import XPos, YPos

from app.agent.prompt import money
from app.billing.invoice import FONTS
from app.models import Tender, TenderProfile
from app.tenders.calc import Calc, CalcResult

Kind = Literal["offer", "spec"]
TITLES = {"offer": "Коммерческое предложение", "spec": "Техническая спецификация"}


@dataclass(frozen=True)
class Block:
    """Документ как последовательность абзацев и одной таблицы: из него собираются PDF и DOCX."""

    title: str
    header: list[str]
    intro: list[str]
    columns: list[str]
    widths: list[int]
    rows: list[list[str]]
    total: str | None
    footer: list[str]


def amount(value: Decimal) -> str:
    whole = int(value)
    if value == whole:
        return money(whole)
    text = f"{value:,.2f}".replace(",", " ").replace(".", ",")
    return f"{text} ₸"


def count(value: Decimal) -> str:
    text = format(value.normalize(), "f")
    return text.replace(".", ",")


def lot_line(tender: Tender) -> str:
    parts = []
    if tender.announce_number:
        parts.append(f"объявление № {tender.announce_number}")
    if tender.lot_number:
        parts.append(f"лот № {tender.lot_number}")
    suffix = f" ({', '.join(parts)})" if parts else ""
    return f"Закупка: {tender.title}{suffix}"


def supplier_lines(profile: TenderProfile) -> list[str]:
    lines = [f"Поставщик: {profile.name}, БИН/ИИН {profile.bin}"]
    if profile.address:
        lines.append(f"Адрес: {profile.address}")
    contacts = ", ".join(item for item in (profile.phone, profile.email) if item)
    if contacts:
        lines.append(f"Контакты: {contacts}")
    return lines


def bank_lines(profile: TenderProfile) -> list[str]:
    lines = []
    if profile.bank:
        lines.append(f"Банк: {profile.bank}")
    if profile.iik:
        lines.append(f"ИИК: {profile.iik}")
    if profile.bik:
        lines.append(f"БИК: {profile.bik}")
    return lines


def signature(profile: TenderProfile) -> str:
    return f"Руководитель ____________________ {profile.director or ''}".rstrip()


def build(
    kind: Kind,
    *,
    tender: Tender,
    profile: TenderProfile,
    calc: Calc,
    result: CalcResult,
    issued: date,
) -> Block:
    customer = []
    if tender.customer_name:
        bin_part = f", БИН {tender.customer_bin}" if tender.customer_bin else ""
        customer.append(f"Заказчик: {tender.customer_name}{bin_part}")
    header = [*supplier_lines(profile), *customer, f"Дата: {issued:%d.%m.%Y}"]
    if kind == "offer":
        rows = [
            [
                str(index),
                line.name,
                line.unit,
                count(line.quantity),
                amount(item.unit_price),
                money(item.offer_kzt),
            ]
            for index, (line, item) in enumerate(zip(calc.lines, result.lines, strict=True), 1)
        ]
        footer = []
        if calc.delivery_kzt:
            footer.append("Стоимость указана с учётом доставки до заказчика.")
        footer += [*bank_lines(profile), "", signature(profile)]
        return Block(
            title=TITLES[kind],
            header=header,
            intro=[lot_line(tender), "Предлагаем поставить на следующих условиях:"],
            columns=["№", "Наименование", "Ед.", "Кол-во", "Цена за ед.", "Сумма"],
            widths=[8, 72, 14, 18, 34, 34],
            rows=rows,
            total=f"Итого: {money(result.offer_kzt)}",
            footer=footer,
        )
    rows = [
        [str(index), line.name, line.spec or "", line.unit, count(line.quantity)]
        for index, line in enumerate(calc.lines, 1)
    ]
    return Block(
        title=TITLES[kind],
        header=header,
        intro=[lot_line(tender)],
        columns=["№", "Наименование", "Характеристики", "Ед.", "Кол-во"],
        widths=[8, 55, 85, 14, 18],
        rows=rows,
        total=None,
        footer=["", signature(profile)],
    )


def render_pdf(block: Block) -> bytes:
    pdf = FPDF(format="A4")
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.add_font("DejaVu", "", FONTS / "DejaVuSans.ttf")
    pdf.add_font("DejaVu", "B", FONTS / "DejaVuSans-Bold.ttf")
    pdf.set_title(block.title)
    pdf.add_page()
    pdf.set_font("DejaVu", "", 10)
    for line in block.header:
        pdf.multi_cell(0, 5, line, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(6)
    pdf.set_font("DejaVu", "B", 14)
    pdf.multi_cell(0, 8, block.title, align="C", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(3)
    pdf.set_font("DejaVu", "", 10)
    for line in block.intro:
        pdf.multi_cell(0, 6, line, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(2)
    pdf.set_font("DejaVu", "", 9)
    with pdf.table(col_widths=tuple(block.widths), text_align="LEFT") as table:
        header = table.row()
        for label in block.columns:
            header.cell(label)
        for values in block.rows:
            row = table.row()
            for value in values:
                row.cell(value)
    if block.total:
        pdf.ln(3)
        pdf.set_font("DejaVu", "B", 11)
        pdf.cell(0, 7, block.total, align="R", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(4)
    pdf.set_font("DejaVu", "", 10)
    for line in block.footer:
        if line:
            pdf.multi_cell(0, 6, line, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        else:
            pdf.ln(6)
    return bytes(pdf.output())


W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="rels" ContentType="application/'
    'vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/word/document.xml" ContentType="application/'
    'vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    "</Types>"
)
RELS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/'
    'relationships/officeDocument" Target="word/document.xml"/>'
    "</Relationships>"
)
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
FONT = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>'


def run(text: str, *, bold: bool = False, size: int = 20) -> str:
    props = f'{FONT}{"<w:b/>" if bold else ""}<w:sz w:val="{size}"/>'
    clean = escape(CONTROL.sub("", text))
    return f'<w:r><w:rPr>{props}</w:rPr><w:t xml:space="preserve">{clean}</w:t></w:r>'


def paragraph(text: str, *, bold: bool = False, size: int = 20, align: str | None = None) -> str:
    props = f'<w:pPr><w:jc w:val="{align}"/></w:pPr>' if align else ""
    return f"<w:p>{props}{run(text, bold=bold, size=size) if text else ''}</w:p>"


def table(block: Block) -> str:
    unit = 9000 // sum(block.widths)
    grid = "".join(f'<w:gridCol w:w="{width * unit}"/>' for width in block.widths)
    borders = "".join(
        f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>'
        for side in ("top", "left", "bottom", "right", "insideH", "insideV")
    )

    def cells(values: list[str], bold: bool) -> str:
        return (
            "<w:tr>"
            + "".join(
                f'<w:tc><w:tcPr><w:tcW w:w="{width * unit}" w:type="dxa"/></w:tcPr>'
                f"{paragraph(value, bold=bold, size=18)}</w:tc>"
                for value, width in zip(values, block.widths, strict=True)
            )
            + "</w:tr>"
        )

    rows = cells(block.columns, True) + "".join(cells(row, False) for row in block.rows)
    return (
        f'<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>{borders}'
        f"</w:tblBorders></w:tblPr><w:tblGrid>{grid}</w:tblGrid>{rows}</w:tbl>"
    )


def render_docx(block: Block) -> bytes:
    body = "".join(paragraph(line) for line in block.header)
    body += paragraph("") + paragraph(block.title, bold=True, size=28, align="center")
    body += "".join(paragraph(line) for line in block.intro)
    body += table(block)
    if block.total:
        body += paragraph(block.total, bold=True, size=22, align="right")
    body += "".join(paragraph(line) for line in block.footer)
    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f"<w:document {W}><w:body>{body}"
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1134"'
        ' w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>'
        "</w:body></w:document>"
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", CONTENT_TYPES)
        archive.writestr("_rels/.rels", RELS)
        archive.writestr("word/document.xml", document)
    return buffer.getvalue()
