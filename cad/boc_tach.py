"""Bóc tách khối lượng từ bản vẽ kỹ sư đã vẽ, tự cộng và xuất Excel đối chiếu. Không sửa bản vẽ."""

from __future__ import annotations

import json
import re
import time
import unicodedata
import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path

LISP = Path(__file__).resolve().parent / "boc_tach.lsp"
READ_TIMEOUT_S = 200  # Claude Desktop bỏ cuộc sau khoảng 4 phút
UNITS = {"mm": 0.001, "cm": 0.01, "m": 1.0}
INSUNITS = {4: "mm", 5: "cm", 6: "m"}
CURVES = {"LINE", "LWPOLYLINE", "POLYLINE", "ARC", "CIRCLE", "ELLIPSE", "SPLINE"}
UNMEASURED = {"MLINE", "ACAD_PROXY_ENTITY"}
KINDS = {"dem": "bộ", "dai": "m", "dien_tich": "m2"}
SUMMARY_ROWS = 80


@dataclass
class Entity:
    handle: str
    kind: str
    layer: str
    name: str
    count: int
    length: float | None
    area: float | None
    start: tuple
    end: tuple
    attributes: dict = field(default_factory=dict)


@dataclass
class Drawing:
    insunits: int
    extents: tuple
    layers: dict  # tên -> (cờ, màu)
    nested: dict  # block -> số block con bên trong
    entities: list


# --- Đọc bản vẽ ---


def parse(text: str) -> Drawing:
    def string(value):
        return json.loads(f'"{value}"')

    def number(value):
        return float(value) if value else None

    drawing, end = Drawing(0, (), {}, {}, []), None
    for line in text.splitlines():
        code, *cells = line.split("\t")
        if code == "E":
            tail = [string(c) for c in cells[11:]]
            drawing.entities.append(Entity(
                cells[0], cells[1], string(cells[2]), string(cells[3]), int(cells[4]),
                number(cells[5]), number(cells[6]),
                (number(cells[7]), number(cells[8])), (number(cells[9]), number(cells[10])),
                dict(zip(tail[::2], tail[1::2]))))
        elif code == "L":
            drawing.layers[string(cells[0])] = (int(cells[1]), int(cells[2]))
        elif code == "N":
            drawing.nested[string(cells[0])] = int(cells[1])
        elif code == "U":
            drawing.insunits, drawing.extents = int(cells[0]), tuple(number(c) for c in cells[1:])
        elif code == "END":
            end = int(cells[0])
    if end != len(drawing.entities):
        raise ValueError("Đọc bản vẽ chưa trọn vẹn, chưa cộng gì. Hãy thử lại.")
    return drawing


_own_scripts: set[str] = set()


def is_own_script(command, params) -> bool:
    """Ngoại lệ duy nhất của chế độ chỉ đọc: đúng tệp LISP mà read_drawing vừa tạo."""
    return command == "execute-lisp" and params.get("code_file") in _own_scripts


async def read_drawing(backend) -> Drawing:
    out = backend._ipc_dir / f"boc-tach-{uuid.uuid4().hex}.txt"
    call = out.with_suffix(".lsp")
    call.write_text(f'(progn (load "{LISP.as_posix()}") (cscc-boc-tach "{out.as_posix()}"))', encoding="ascii")
    _own_scripts.add(call.as_posix())
    try:
        result = await backend._dispatch("execute-lisp", {"code_file": call.as_posix()}, timeout=READ_TIMEOUT_S)
    finally:
        _own_scripts.discard(call.as_posix())
    if not result.ok:
        raise RuntimeError(f"Không đọc được bản vẽ: {result.error}")
    drawing = parse(out.read_text(encoding="ascii"))
    out.unlink()
    call.unlink()
    return drawing


def metre_factor(drawing: Drawing, unit: str | None) -> tuple[str, float]:
    """Không đoán đơn vị: sai đơn vị là sai cả bảng khối lượng."""
    if unit:
        if unit not in UNITS:
            raise ValueError("don_vi phải là mm, cm hoặc m")
        return unit, UNITS[unit]
    declared = INSUNITS.get(drawing.insunits)
    # Toạ độ VN-2000 TP.HCM (X ~ 600.000, Y ~ 1.190.000) luôn tính bằng mét.
    xs, ys = drawing.extents[0::2], drawing.extents[1::2]
    vn2000 = min(xs) > 400_000 and max(xs) < 800_000 and min(ys) > 1_000_000 and max(ys) < 1_400_000
    if declared is None or (vn2000 and declared != "m"):
        said = declared or "không rõ / hệ inch"
        hint = " Toạ độ giống VN-2000, thường là m." if vn2000 else ""
        raise ValueError(f"CAN_XAC_NHAN_DON_VI: bản vẽ khai đơn vị là {said}, chưa chắc đúng.{hint} "
                         "Hỏi người dùng 1 đơn vị trong bản vẽ là mm, cm hay m, rồi gọi lại kèm don_vi.")
    return declared, UNITS[declared]


# --- Cộng khối lượng ---


def key(value) -> str:
    return unicodedata.normalize("NFC", str(value)).casefold().strip()


def matches(value, patterns) -> bool:
    for pattern in patterns:
        regex = "".join({"*": ".*", "?": "."}.get(c, re.escape(c)) for c in key(pattern))
        if re.fullmatch(regex, key(value), re.S):
            return True
    return False


def as_list(value) -> list:
    return [] if value is None else [value] if isinstance(value, str) else list(value)


def quantity(entities, kind: str, factor: float) -> float:
    if kind == "dem":
        return sum(e.count for e in entities if e.kind == "INSERT")
    if kind == "dai":
        return round(sum(e.length or 0 for e in entities) * factor, 3)
    return round(sum(e.area or 0 for e in entities) * factor ** 2, 3)


def row(name, source, kind, value, expected, tolerance, note="") -> dict:
    """tolerance (%) chỉ áp dụng cho chiều dài, diện tích; đếm bộ thì phải khớp tuyệt đối."""
    limit = 0 if kind == "dem" else tolerance
    result = dict(hang_muc=name, nguon=source, don_vi=KINDS[kind], ban_ve=value, doi_chieu=expected,
                  sai_so=limit, ghi_chu=note)
    if expected is not None:
        difference = round(value - expected, 3)
        result["chenh_lech"] = difference
        result["ket_luan"] = ("Khớp" if abs(difference) <= abs(expected) * limit / 100 + 1e-9
                              else "Bản vẽ nhiều hơn" if difference > 0 else "Bản vẽ ít hơn")
    return result


def compare(entities, table, factor, tolerance) -> tuple[list, list]:
    rows, warnings, used = [], [], {}
    for item in table or []:
        unknown = set(item) - {"hang_muc", "khoi_luong", "block", "layer", "thuoc_tinh", "tinh"}
        blocks, layers = as_list(item.get("block")), as_list(item.get("layer"))
        name = item.get("hang_muc")
        kind = item.get("tinh") or ("dem" if blocks else "dai")
        if unknown or not name or not (blocks or layers) or kind not in KINDS or (blocks and kind != "dem"):
            raise ValueError(f"Hạng mục đối chiếu chưa đúng mẫu: {json.dumps(item, ensure_ascii=False)}")
        wanted = {key(tag): as_list(v) for tag, v in (item.get("thuoc_tinh") or {}).items()}
        chosen = []
        for e in entities:
            attributes = {key(tag): v for tag, v in e.attributes.items()}
            measured = {"dem": e.kind == "INSERT", "dai": e.length is not None, "dien_tich": e.area is not None}[kind]
            if (measured and (not blocks or matches(e.name, blocks)) and (not layers or matches(e.layer, layers))
                    and all(tag in attributes and matches(attributes[tag], v) for tag, v in wanted.items())):
                chosen.append(e)
        source = "; ".join(filter(None, [
            blocks and "Block: " + ", ".join(blocks), layers and "Layer: " + ", ".join(layers),
            wanted and "Thuộc tính: " + ", ".join(f"{t}={v}" for t, v in item["thuoc_tinh"].items())]))
        expected = item.get("khoi_luong")
        rows.append(row(name, source, kind, quantity(chosen, kind, factor),
                        None if expected is None else float(expected), tolerance,
                        "" if chosen else "Không tìm thấy trong bản vẽ"))
        if not chosen:
            warnings.append(f"Hạng mục '{name}' không khớp đối tượng nào ({source}).")
        if kind == "dien_tich" and len({e.kind == "HATCH" for e in chosen}) == 2:
            warnings.append(f"Hạng mục '{name}' cộng cả hatch lẫn đường bao khép kín, có thể tính diện tích hai lần.")
        shared = {used[e.handle, kind] for e in chosen if (e.handle, kind) in used}
        if shared:
            warnings.append(f"Hạng mục '{name}' dùng chung đối tượng với: {', '.join(sorted(shared))} - bị tính hai lần.")
        for e in chosen:
            used[e.handle, kind] = name

    # Phần chưa gán hạng mục vẫn liệt kê đủ, để không sót khối lượng.
    groups = defaultdict(list)
    for e in entities:
        if e.kind == "INSERT":
            groups["dem", "Block", e.name].append(e)
        if e.length is not None:
            groups["dai", "Layer", e.layer].append(e)
        if e.kind == "HATCH" and e.area is not None:
            groups["dien_tich", "Hatch trên layer", e.layer].append(e)
    order = list(KINDS)
    for (kind, label, name), members in sorted(groups.items(), key=lambda g: (order.index(g[0][0]), key(g[0][2]))):
        rest = [e for e in members if (e.handle, kind) not in used]
        if rest:
            rows.append(row(name, label, kind, quantity(rest, kind, factor), None, tolerance,
                            "Chưa gán hạng mục" if table else ""))
    return rows, warnings


def inspect(drawing: Drawing, entities) -> list[str]:
    warnings = []

    def handles(items):
        shown = ", ".join(e.handle for e in items[:10])
        return f"mã đối tượng {shown}" + (f" và {len(items) - 10} đối tượng khác" if len(items) > 10 else "")

    seen = defaultdict(list)
    for e in entities:
        if e.kind == "INSERT" and e.start[0] is not None:
            seen[e.name, round(e.start[0], 3), round(e.start[1], 3)].append(e)
        elif e.length and None not in e.start + e.end:
            ends = sorted((round(p[0], 3), round(p[1], 3)) for p in (e.start, e.end))
            seen[e.kind, e.layer, round(e.length, 3), tuple(ends)].append(e)
    extra = [e for group in seen.values() for e in group[1:]]
    if extra:
        warnings.append(f"{len(extra)} đối tượng nghi vẽ trùng (chồng lên nhau), ĐANG được cộng: {handles(extra)}.")
    hidden = Counter(e.layer for e in entities
                     if (e.kind == "INSERT" or e.length or e.area)
                     and (drawing.layers.get(e.layer, (0, 1))[0] & 1 or drawing.layers.get(e.layer, (0, 1))[1] < 0))
    for layer, count in hidden.most_common(10):
        warnings.append(f"Layer '{layer}' đang tắt/đóng băng nhưng {count} đối tượng trên đó vẫn được cộng.")
    zero = [e for e in entities if e.kind in CURVES and e.length == 0]
    if zero:
        warnings.append(f"{len(zero)} đường có chiều dài bằng 0: {handles(zero)}.")
    failed = [e for e in entities if e.kind in UNMEASURED or (e.kind in CURVES and e.length is None)]
    if failed:
        warnings.append(f"{len(failed)} đối tượng không đo được chiều dài, CHƯA cộng: {handles(failed)}.")
    xrefs = sorted({e.name for e in entities if e.kind == "XREF"})
    if xrefs:
        warnings.append(f"Bản vẽ tham chiếu ngoài (xref) CHƯA được cộng: {', '.join(xrefs)}.")
    counted = {e.name for e in entities if e.kind == "INSERT"}
    for name in sorted(counted & set(drawing.nested))[:10]:
        warnings.append(f"Block '{name}' chứa {drawing.nested[name]} block con bên trong, block con CHƯA được đếm riêng.")
    return warnings


# --- Xuất Excel ---


def write_excel(file: Path, title: str, unit: str, factor: float, tolerance: float, rows, entities, warnings):
    from openpyxl import Workbook
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    from openpyxl.formatting.rule import FormulaRule
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    book = Workbook()

    def put(sheet, r, c, value):
        cell = sheet.cell(r, c)
        if isinstance(value, str):
            cell.value = ILLEGAL_CHARACTERS_RE.sub(" ", value)
            cell.data_type = "s"  # tên layer bắt đầu bằng "=" không được thành công thức
        else:
            cell.value = value
        return cell

    def sheet_with(name, headers, widths, first=1):
        sheet = book.create_sheet(name)
        for c, (header, width) in enumerate(zip(headers, widths), 1):
            cell = put(sheet, first, c, header)
            cell.font = Font(name="Calibri", bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="1F4E78")
            cell.alignment = Alignment(wrap_text=True, vertical="center", horizontal="center")
            sheet.column_dimensions[get_column_letter(c)].width = width
        sheet.freeze_panes = sheet.cell(first + 1, 1)
        sheet.page_setup.orientation, sheet.page_setup.paperSize = "landscape", 9  # A4 ngang, vừa bề rộng
        sheet.page_setup.fitToWidth, sheet.page_setup.fitToHeight = 1, 0
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        return sheet

    book.remove(book.active)
    top = 5
    sheet = sheet_with("Đối chiếu", ["STT", "Hạng mục", "Nguồn trong bản vẽ", "ĐVT", "KL bản vẽ", "KL đối chiếu",
                                     "Chênh lệch", "Chênh lệch %", "Kết luận", "Ghi chú"],
                       [6, 34, 34, 8, 14, 14, 13, 13, 19, 30], top)
    put(sheet, 1, 1, "BẢNG ĐỐI CHIẾU KHỐI LƯỢNG").font = Font(name="Calibri", bold=True, size=14)
    put(sheet, 2, 1, f"Bản vẽ: {title}   |   Lập lúc: {time.strftime('%d/%m/%Y %H:%M')}   |   1 đơn vị vẽ = 1 {unit}")
    put(sheet, 3, 1, "Sai số cho phép (m, m2), %:")
    put(sheet, 3, 5, tolerance)
    put(sheet, 3, 6, "Nhập KL đối chiếu vào cột màu vàng, bảng tự tính. Chiều dài đo trên bản vẽ, chưa gồm độ võng, đầu cáp, hao hụt.")
    yellow = PatternFill("solid", fgColor="FFF2CC")
    sheet.cell(3, 5).fill = yellow
    for i, item in enumerate(rows, 1):
        r = top + i
        for c, value in enumerate([i, item["hang_muc"], item["nguon"], item["don_vi"], item["ban_ve"], item["doi_chieu"]], 1):
            put(sheet, r, c, value)
        limit = "0" if item["don_vi"] == KINDS["dem"] else "$E$3/100"
        sheet.cell(r, 7, f'=IF(F{r}="","",ROUND(E{r}-F{r},3))')
        sheet.cell(r, 8, f'=IF(F{r}="","",IF(F{r}=0,"",G{r}/F{r}))').number_format = "0.0%"
        sheet.cell(r, 9, f'=IF(F{r}="","Chưa có số đối chiếu",IF(ABS(G{r})<=ABS(F{r})*{limit}+0.000000001,"Khớp",'
                         f'IF(G{r}>0,"Bản vẽ nhiều hơn","Bản vẽ ít hơn")))')
        put(sheet, r, 10, item["ghi_chu"])
        sheet.cell(r, 6).fill = yellow
        for c in (5, 6, 7):
            sheet.cell(r, c).number_format = "#,##0" if item["don_vi"] == KINDS["dem"] else "#,##0.00"
    if rows:
        area, first = f"I{top + 1}:I{top + len(rows)}", f"$I{top + 1}"
        sheet.conditional_formatting.add(area, FormulaRule(formula=[f'{first}="Khớp"'], fill=PatternFill("solid", bgColor="C6EFCE")))
        sheet.conditional_formatting.add(area, FormulaRule(formula=[f'LEFT({first},6)="Bản vẽ"'], fill=PatternFill("solid", bgColor="FFC7CE")))
        sheet.auto_filter.ref = f"A{top}:J{top + len(rows)}"

    sheet = sheet_with("Cảnh báo", ["STT", "Cần kiểm tra lại"], [6, 130])
    for i, text in enumerate(warnings or ["Không phát hiện bất thường."], 1):
        put(sheet, i + 1, 1, i)
        put(sheet, i + 1, 2, text).alignment = Alignment(wrap_text=True)

    sheet = sheet_with("Thuộc tính block", ["Block", "Thuộc tính", "Giá trị", "Số lượng"], [30, 24, 40, 12])
    values = Counter()
    for e in entities:
        if e.kind == "INSERT":
            for tag, value in e.attributes.items():
                values[e.name, tag, value.strip()] += e.count
    for r, ((name, tag, value), count) in enumerate(sorted(values.items()), 2):
        for c, cell in enumerate([name, tag, value, count], 1):
            put(sheet, r, c, cell)

    sheet = sheet_with("Chi tiết", ["Mã đối tượng", "Loại", "Layer", "Block", "Số lượng", "Dài (m)", "Diện tích (m2)",
                                    "X", "Y", "Thuộc tính"], [14, 14, 26, 26, 10, 12, 14, 15, 15, 50])
    r = 1
    for e in entities:
        if e.kind not in ("INSERT", "XREF") and e.length is None and e.area is None:
            continue
        r += 1
        for c, value in enumerate([
                e.handle, e.kind, e.layer, e.name, e.count if e.kind == "INSERT" else None,
                None if e.length is None else round(e.length * factor, 3),
                None if e.area is None else round(e.area * factor ** 2, 3),
                e.start[0], e.start[1], "; ".join(f"{t}={v}" for t, v in e.attributes.items())], 1):
            put(sheet, r, c, value)
    sheet.auto_filter.ref = f"A1:J{r}"

    book.save(file)


# --- Công cụ MCP ---


async def boc_tach_khoi_luong(
    don_vi: str | None = None,
    chi_layer: list[str] | None = None,
    bang_doi_chieu: list[dict] | None = None,
    sai_so_phan_tram: float = 1.0,
    xuat_file: bool = True,
    thu_muc: str | None = None,
) -> str:
    """Bóc tách khối lượng từ bản vẽ kỹ sư đã vẽ sẵn: tự cộng và xuất Excel đối chiếu. Chỉ đọc bản vẽ.

    Đếm block, cộng chiều dài theo layer, diện tích hatch, thống kê thuộc tính block; cảnh báo vẽ trùng,
    layer tắt, xref, block lồng nhau. Luôn báo lại các cảnh báo cho người dùng, không tự trừ số.

    don_vi: "mm" | "cm" | "m" - 1 đơn vị trong bản vẽ. Bỏ trống trước; nếu bị báo CAN_XAC_NHAN_DON_VI thì HỎI người dùng.
    chi_layer: chỉ tính các layer này (dùng được * và ?). Bỏ trống = tất cả.
    bang_doi_chieu: số liệu dự toán/hợp đồng/GIS cần so. Lần đầu nên bỏ trống để xem tên block, layer, rồi ghép:
      [{"hang_muc": "Đèn LED 100W", "khoi_luong": 25, "block": ["DEN_LED*"], "thuoc_tinh": {"CONGSUAT": "100W"}},
       {"hang_muc": "Cáp ngầm 4x16", "khoi_luong": 1250, "layer": ["CAP_NGAM"]}]
      "tinh": "dem" | "dai" | "dien_tich" (mặc định: có block thì đếm, chỉ có layer thì cộng dài).
      Không rõ block/layer nào ứng với hạng mục nào thì hỏi, không đoán. Không có số thì bỏ "khoi_luong".
    sai_so_phan_tram: sai số coi là khớp cho m và m2; số đếm phải khớp tuyệt đối.
    xuat_file: ghi Excel (trang Đối chiếu, Cảnh báo, Thuộc tính block, Chi tiết) cạnh bản vẽ, hoặc vào thu_muc.
    """
    from autocad_mcp.client import get_backend

    try:
        backend = await get_backend()
        drawing = await read_drawing(backend)
        source = Path(backend._worker_state["drawing"])
        unit, factor = metre_factor(drawing, don_vi)
        entities = [e for e in drawing.entities if not chi_layer or matches(e.layer, chi_layer)]
        rows, warnings = compare(entities, bang_doi_chieu, factor, sai_so_phan_tram)
        warnings += inspect(drawing, entities)
        answer = dict(ok=True, ban_ve=str(source), don_vi_ban_ve=unit, so_doi_tuong=len(entities),
                      canh_bao=warnings, so_dong=len(rows), bang=rows[:SUMMARY_ROWS])
        if len(rows) > SUMMARY_ROWS:
            answer["luu_y"] = f"Chỉ hiện {SUMMARY_ROWS} dòng đầu, đủ {len(rows)} dòng trong file Excel."
        if xuat_file:
            folder = Path(thu_muc) if thu_muc else source.parent
            file = folder / f"{source.stem}-khoi-luong-{time.strftime('%Y%m%d-%H%M%S')}.xlsx"
            try:
                write_excel(file, source.name, unit, factor, sai_so_phan_tram, rows, entities, warnings)
                answer["file"] = str(file)
            except OSError as exc:
                answer["loi_xuat_file"] = f"Chưa xuất được file vào {folder}: {exc}. Chọn thu_muc khác."
        return json.dumps(answer, ensure_ascii=False)
    except (RuntimeError, ValueError) as exc:
        return json.dumps(dict(ok=False, error=str(exc)), ensure_ascii=False)
