import csv
import io
import re
import sys
import zipfile
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from itertools import chain, islice
from typing import Any

from openpyxl import load_workbook
from openpyxl.worksheet.worksheet import Worksheet

from app.catalog.mapping import header_match_score, known_field_matches, normalize_header

Row = list[Any]

CSV_MAX_FIELD_BYTES = 10 * 1024 * 1024
XLSX_MAX_UNCOMPRESSED_BYTES = 400 * 1024 * 1024
XLSX_RATIO_FLOOR_BYTES = 20 * 1024 * 1024
XLSX_MAX_RATIO = 100
HEADER_LOOKAHEAD = 30
HEADER_SCAN_MAX = 200
MAX_VERTICAL_MERGE = 500
ZERO_PAD_FMT = re.compile(r"0{2,}")
ARCHIVE_SHEET = re.compile(
    r"(?:^|\s)(?:архив\w*|archiv\w*|стар(?:ый|ая|ое|ые)\d*|old\d*|копи[яи]\d*|copy\d*|backup\d*|бэкап\w*)(?:\s|$)"
)
BINARY_PREFIXES = (
    b"PK\x03\x04",
    b"PK\x05\x06",
    b"\xd0\xcf\x11\xe0",
    b"%PDF",
    b"\x89PNG",
    b"\xff\xd8\xff",
    b"GIF8",
)


FILE_ERRORS = {
    "bad_csv": "файл не читается как CSV — сохраните его из Excel как .xlsx "
    "или CSV и загрузите снова",
    "bad_xlsx": "Excel-файл повреждён или не открывается — откройте его в Excel, "
    "сохраните как .xlsx и загрузите снова",
    "unknown_encoding": "кодировка файла не распознана — сохраните CSV в UTF-8",
    "no_header": "не найдена строка с названиями колонок — добавьте над товарами строку "
    "«Название, Цена, Остаток»",
    "no_data_rows": "под названиями колонок нет товаров — добавьте строки с товарами",
}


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


def is_empty(row: Row) -> bool:
    return all(v is None or (isinstance(v, str) and not v.strip()) for v in row)


def _last_non_empty(row: Row) -> int:
    for idx in range(len(row) - 1, -1, -1):
        v = row[idx]
        if v is not None and (not isinstance(v, str) or v.strip()):
            return idx + 1
    return 0


def unique_headers(raw: Row) -> list[str]:
    seen: dict[str, int] = {}
    headers = []
    for i, cell in enumerate(raw):
        name = str(cell).strip() if cell is not None and str(cell).strip() else f"Колонка {i + 1}"
        seen[name] = seen.get(name, 0) + 1
        headers.append(name if seen[name] == 1 else f"{name} ({seen[name]})")
    return headers


def _find_header_index(buffered: list[Row]) -> int | None:
    scored: list[tuple[int, int, int, int]] = []
    for idx, row in enumerate(buffered):
        if is_empty(row):
            continue
        exact, total = header_match_score(row)
        non_empty = sum(1 for v in row if v is not None and (not isinstance(v, str) or v.strip()))
        scored.append((idx, exact, total, non_empty))
    if not scored or max(total for _, _, total, _ in scored) < 1:
        return None
    best = max(scored, key=lambda item: (item[1], item[2], item[3], -item[0]))
    return best[0]


def _first_table_row(buffered: list[Row]) -> int | None:
    for idx, row in enumerate(buffered):
        if sum(1 for v in row if v is not None and (not isinstance(v, str) or v.strip())) >= 2:
            return idx
    return None


def _cell_text(val: Any) -> str | None:
    if not isinstance(val, str):
        return None
    text = val.strip()
    return text or None


def _merge_two_row_header(
    header_raw: Row, sub_raw: Row, spans: list[tuple[int, int]]
) -> Row | None:
    if is_empty(sub_raw):
        return None
    for val in sub_raw:
        if val is not None and (not isinstance(val, str) or val.lstrip().startswith("=")):
            return None
    span_parent: dict[int, str] = {}
    has_split_span = False
    for start, end in spans:
        parent = _cell_text(header_raw[start - 1]) if start - 1 < len(header_raw) else None
        if not parent:
            continue
        sub_vals = [
            _cell_text(sub_raw[c - 1]) if c - 1 < len(sub_raw) else None
            for c in range(start, end + 1)
        ]
        if sum(1 for v in sub_vals if v is not None) < 2:
            continue
        has_split_span = True
        for c in range(start, end + 1):
            span_parent[c] = parent
    if not has_split_span:
        return None
    width = max(len(header_raw), len(sub_raw))
    for c in range(1, width + 1):
        if c in span_parent:
            continue
        top = _cell_text(header_raw[c - 1]) if c - 1 < len(header_raw) else None
        sub = _cell_text(sub_raw[c - 1]) if c - 1 < len(sub_raw) else None
        if sub is not None and sub != top:
            return None
    combined: Row = []
    for c in range(1, width + 1):
        top = span_parent.get(c) or (
            _cell_text(header_raw[c - 1]) if c - 1 < len(header_raw) else None
        )
        sub = _cell_text(sub_raw[c - 1]) if c - 1 < len(sub_raw) else None
        if top and sub and sub != top:
            combined.append(f"{top} {sub}")
        else:
            combined.append(top or sub)
    return combined


def _buffer_header(
    source: Iterator[Row],
    h_merges: dict[int, list[tuple[int, int]]] | None = None,
) -> tuple[int, list[str], int, Iterator[tuple[int, Row]]] | None:
    buffered: list[Row] = []
    non_empty_seen = 0
    for row in source:
        buffered.append(row)
        if not is_empty(row):
            non_empty_seen += 1
            if non_empty_seen >= HEADER_LOOKAHEAD:
                break
    header_idx = _find_header_index(buffered)
    if header_idx is None and non_empty_seen >= HEADER_LOOKAHEAD:
        for row in source:
            buffered.append(row)
            if is_empty(row):
                continue
            non_empty_seen += 1
            if header_match_score(row)[1] >= 2:
                header_idx = len(buffered) - 1
                break
            if non_empty_seen >= HEADER_SCAN_MAX:
                break
    if header_idx is None:
        header_idx = _first_table_row(buffered)
    if header_idx is None:
        return None
    header_raw = buffered[header_idx]
    tail_rows = buffered[header_idx + 1 :]
    header_num = header_idx + 1
    spans = h_merges.get(header_num) if h_merges else None
    if spans:
        if not tail_rows:
            nxt = next(source, None)
            if nxt is not None:
                tail_rows.append(nxt)
        if tail_rows:
            merged = _merge_two_row_header(header_raw, tail_rows[0], spans)
            if merged is not None:
                header_raw = merged
                tail_rows = tail_rows[1:]
                header_num += 1
    width = max(
        1,
        _last_non_empty(header_raw),
        *(_last_non_empty(r) for r in tail_rows[:20]),
    )
    headers = unique_headers(header_raw[:width])
    rest = enumerate(chain(tail_rows, source), start=header_num + 1)
    return header_num, headers, width, rest


def _is_archive_sheet(title: str) -> bool:
    normalized = re.sub(r"[\W_]+", " ", title.lower()).strip()
    return bool(ARCHIVE_SHEET.search(normalized))


def is_zip_bomb(unpacked: int, packed: int) -> bool:
    if unpacked > XLSX_MAX_UNCOMPRESSED_BYTES:
        return True
    return unpacked > XLSX_RATIO_FLOOR_BYTES and unpacked > XLSX_MAX_RATIO * packed


def _inspect_xlsx_xml(data: bytes) -> tuple[bool, bool]:
    has_formulas = False
    has_merges = False
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            if is_zip_bomb(sum(info.file_size for info in zf.infolist()), len(data)):
                raise FileFormatError("bad_xlsx")
            for name in zf.namelist():
                if name.startswith("xl/worksheets/sheet") and name.endswith(".xml"):
                    raw = zf.read(name)
                    if b"<f" in raw:
                        has_formulas = True
                    if b"<mergeCell" in raw:
                        has_merges = True
    except zipfile.BadZipFile:
        return False, False
    return has_formulas, has_merges


def _vertical_merges(ws: Worksheet) -> dict[int, dict[int, int]]:
    merges: dict[int, dict[int, int]] = {}
    for rng in ws.merged_cells.ranges:
        if (
            rng.min_col == rng.max_col
            and rng.min_row is not None
            and rng.max_row is not None
            and rng.min_col is not None
            and 0 < rng.max_row - rng.min_row <= MAX_VERTICAL_MERGE
        ):
            merges.setdefault(rng.min_col, {})[rng.min_row] = rng.max_row
    return merges


def _horizontal_merges(ws: Worksheet) -> dict[int, list[tuple[int, int]]]:
    merges: dict[int, list[tuple[int, int]]] = {}
    for rng in ws.merged_cells.ranges:
        if (
            rng.min_row == rng.max_row
            and rng.min_row is not None
            and rng.min_col is not None
            and rng.max_col is not None
            and rng.min_col < rng.max_col
        ):
            merges.setdefault(rng.min_row, []).append((rng.min_col, rng.max_col))
    return merges


def _iter_sheet_rows(
    ws: Any, f_ws: Any | None, merges: dict[int, dict[int, int]] | None
) -> Iterator[Row]:
    active_fill: dict[int, tuple[int, Any]] = {}
    f_iter = f_ws.iter_rows(values_only=True) if f_ws is not None else None
    for row_num, cells in enumerate(ws.iter_rows(values_only=False), start=1):
        f_row = next(f_iter, None) if f_iter is not None else None
        out: Row = []
        for col_num, cell in enumerate(cells, start=1):
            val = cell.value
            if val is None and f_row is not None and col_num - 1 < len(f_row):
                f_val = f_row[col_num - 1]
                if isinstance(f_val, str) and f_val.lstrip().startswith("="):
                    val = f_val
            if (
                isinstance(val, int | float)
                and not isinstance(val, bool)
                and val >= 0
                and (isinstance(val, int) or val.is_integer())
            ):
                fmt = getattr(cell, "number_format", None)
                if isinstance(fmt, str) and ZERO_PAD_FMT.fullmatch(fmt):
                    val = str(int(val)).zfill(len(fmt))
            if merges:
                col_merges = merges.get(col_num)
                if col_merges and row_num in col_merges and val is not None:
                    active_fill[col_num] = (col_merges[row_num], val)
                elif col_num in active_fill:
                    max_row, fill_val = active_fill[col_num]
                    if row_num <= max_row:
                        if val is None:
                            val = fill_val
                    else:
                        del active_fill[col_num]
            out.append(val)
        yield out


@dataclass
class Table:
    headers: list[str]
    header_row: int
    rows: Iterator[tuple[int, Row]]
    total_rows: int | None = None


@dataclass
class _SheetCandidate:
    score: tuple[int, int, int]
    index: int
    headers: list[str]
    header_row: int
    width: int
    rows: Iterator[tuple[int, Row]]
    max_row: int | None


def _open_xlsx_table(data: bytes) -> Table:
    has_formulas, has_merges = _inspect_xlsx_xml(data)
    try:
        wb = load_workbook(io.BytesIO(data), read_only=not has_merges, data_only=True)
    except Exception as exc:
        raise FileFormatError("bad_xlsx") from exc

    f_wb = None
    if has_formulas:
        try:
            f_wb = load_workbook(io.BytesIO(data), read_only=True, data_only=False)
        except Exception:
            f_wb = None

    try:
        visible = [ws for ws in wb.worksheets if ws.sheet_state == "visible"]
        current = [ws for ws in visible if not _is_archive_sheet(ws.title)]
        sheets = current or visible or list(wb.worksheets)
        candidates: list[_SheetCandidate] = []
        for idx, ws in enumerate(sheets):
            f_ws = f_wb.worksheets[wb.worksheets.index(ws)] if f_wb is not None else None
            merges = _vertical_merges(ws) if has_merges else None
            h_merges = _horizontal_merges(ws) if has_merges else None
            sheet_iter = _iter_sheet_rows(ws, f_ws, merges)
            parsed = _buffer_header(sheet_iter, h_merges)
            if parsed is None:
                continue
            header_num, headers, width, rest = parsed
            tail_preview: list[tuple[int, Row]] = []
            has_data = False
            for num, row in rest:
                tail_preview.append((num, row))
                if not is_empty(row):
                    has_data = True
                    break
            full_rest = chain(tail_preview, rest)
            matches = known_field_matches(headers)
            score = (1 if has_data else 0, matches, len(headers))
            candidates.append(
                _SheetCandidate(score, idx, headers, header_num, width, full_rest, ws.max_row)
            )

        if not candidates:
            raise FileFormatError("no_header")

        primary = max(candidates, key=lambda c: (c.score, -c.index))
        norm_primary = [normalize_header(h) for h in primary.headers]

        extras: list[_SheetCandidate] = []
        total_rows = max(primary.max_row - primary.header_row, 0) if primary.max_row else None
        for cand in candidates:
            if cand is primary:
                continue
            if cand.score[0] == 1 and [normalize_header(h) for h in cand.headers] == norm_primary:
                extras.append(cand)
                if total_rows is not None and cand.max_row:
                    total_rows += max(cand.max_row - cand.header_row, 0)

        def stream() -> Iterator[tuple[int, Row]]:
            try:
                last_num = primary.header_row
                for num, row in primary.rows:
                    last_num = num
                    yield num, (list(row) + [None] * primary.width)[: primary.width]
                for extra in extras:
                    offset = last_num
                    for num, row in extra.rows:
                        last_num = offset + (num - extra.header_row)
                        yield last_num, (list(row) + [None] * primary.width)[: primary.width]
            finally:
                wb.close()
                if f_wb is not None:
                    f_wb.close()

        return Table(primary.headers, primary.header_row, stream(), total_rows)
    except Exception:
        wb.close()
        if f_wb is not None:
            f_wb.close()
        raise


def _pad(rows: Iterator[tuple[int, Row]], width: int) -> Iterator[tuple[int, Row]]:
    for number, row in rows:
        yield number, (list(row) + [None] * width)[:width]


def open_table(data: bytes, file_type: str) -> Table:
    if file_type == "xlsx":
        return _open_xlsx_table(data)
    source, max_row = _csv_rows(data)
    parsed = _buffer_header(source)
    if parsed is None:
        raise FileFormatError("no_header")
    header_num, headers, width, rest = parsed
    total = max(max_row - header_num, 0) if max_row else None
    return Table(headers, header_num, _pad(rest, width), total)


def preview(data: bytes, file_type: str, limit: int = 5) -> tuple[list[str], list[Row]]:
    table = open_table(data, file_type)
    sample: list[Row] = []
    try:
        for _, row in table.rows:
            if is_empty(row):
                continue
            sample.append(row)
            if len(sample) >= limit:
                break
    finally:
        close = getattr(table.rows, "close", None)
        if callable(close):
            close()
    if not sample:
        raise FileFormatError("no_data_rows")
    return table.headers, sample
