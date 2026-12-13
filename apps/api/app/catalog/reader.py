import csv
import io
import sys
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from itertools import islice
from typing import Any

from openpyxl import load_workbook

from app.catalog.mapping import known_field_matches

Row = list[Any]

CSV_MAX_FIELD_BYTES = 10 * 1024 * 1024
BINARY_PREFIXES = (
    b"PK\x03\x04",
    b"PK\x05\x06",
    b"\xd0\xcf\x11\xe0",
    b"%PDF",
    b"\x89PNG",
    b"\xff\xd8\xff",
    b"GIF8",
)


class FileFormatError(Exception):
    pass


def _decode(data: bytes) -> str:
    if data.startswith(BINARY_PREFIXES):
        raise FileFormatError("bad_csv")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            text = data.decode("utf-16")
        except UnicodeDecodeError as exc:
            raise FileFormatError("unknown_encoding") from exc
        if "\x00" in text:
            raise FileFormatError("bad_csv")
        return text
    for encoding in ("utf-8-sig", "cp1251"):
        try:
            text = data.decode(encoding)
        except UnicodeDecodeError:
            continue
        if "\x00" in text:
            raise FileFormatError("bad_csv")
        return text
    raise FileFormatError("unknown_encoding")


def _detect_delimiter(text: str) -> str:
    sample = text[:65536]
    best_score: tuple[int, int, int] = (0, 0, 0)
    best_delim = ","
    for delim in (";", "\t", ","):
        try:
            rows = [
                r
                for r in islice(
                    csv.reader(
                        io.StringIO(sample), delimiter=delim, quotechar='"', doublequote=True
                    ),
                    40,
                )
                if not is_empty(r)
            ]
        except csv.Error:
            continue
        widths = [len(r) for r in rows if len(r) >= 2]
        if not widths:
            continue
        mode_w, mode_count = Counter(widths).most_common(1)[0]
        header_hits = max((known_field_matches(r) for r in rows[:20]), default=0)
        score = (header_hits, mode_count, mode_w)
        if score > best_score:
            best_score = score
            best_delim = delim
    return best_delim


def _csv_rows(data: bytes) -> tuple[Iterator[Row], int]:
    csv.field_size_limit(max(csv.field_size_limit(), min(sys.maxsize, CSV_MAX_FIELD_BYTES)))
    text = _decode(data)
    delimiter = _detect_delimiter(text)
    reader = csv.reader(io.StringIO(text), delimiter=delimiter, quotechar='"', doublequote=True)

    def rows() -> Iterator[Row]:
        try:
            yield from reader
        except csv.Error as exc:
            raise FileFormatError("bad_csv") from exc

    return rows(), text.count("\n") + 1


def _xlsx_rows(data: bytes) -> tuple[Iterator[Row], int | None]:
    try:
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:
        raise FileFormatError("bad_xlsx") from exc
    ws = wb.worksheets[0]

    def rows() -> Iterator[Row]:
        try:
            for row in ws.iter_rows(values_only=True):
                yield list(row)
        finally:
            wb.close()

    return rows(), ws.max_row


def is_empty(row: Row) -> bool:
    return all(v is None or (isinstance(v, str) and not v.strip()) for v in row)


def unique_headers(raw: Row) -> list[str]:
    seen: dict[str, int] = {}
    headers = []
    for i, cell in enumerate(raw):
        name = str(cell).strip() if cell is not None and str(cell).strip() else f"Колонка {i + 1}"
        seen[name] = seen.get(name, 0) + 1
        headers.append(name if seen[name] == 1 else f"{name} ({seen[name]})")
    return headers


@dataclass
class Table:
    headers: list[str]
    header_row: int
    rows: Iterator[tuple[int, Row]]
    total_rows: int | None = None


def _pad(rows: Iterator[tuple[int, Row]], width: int) -> Iterator[tuple[int, Row]]:
    for number, row in rows:
        yield number, (list(row) + [None] * width)[:width]


def open_table(data: bytes, file_type: str) -> Table:
    source, max_row = _xlsx_rows(data) if file_type == "xlsx" else _csv_rows(data)
    numbered = enumerate(source, start=1)
    for number, row in numbered:
        if not is_empty(row):
            headers = unique_headers(row)
            total = max(max_row - number, 0) if max_row else None
            return Table(headers, number, _pad(numbered, len(headers)), total)
    raise FileFormatError("no_header")


def preview(data: bytes, file_type: str, limit: int = 5) -> tuple[list[str], list[Row]]:
    table = open_table(data, file_type)
    sample: list[Row] = []
    for _, row in table.rows:
        if is_empty(row):
            continue
        sample.append(row)
        if len(sample) >= limit:
            break
    if not sample:
        raise FileFormatError("no_data_rows")
    return table.headers, sample
