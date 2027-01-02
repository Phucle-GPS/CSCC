"""Kiểm thử bóc tách và chế độ chỉ đọc. Lệnh chạy: xem test_cscc_cad.py.

MiniLisp đủ để chạy thật boc_tach.lsp trên bản vẽ giả; nó không thay được việc thử trên AutoCAD.
"""

import asyncio
import json
import math
import re
from pathlib import Path

import pytest

import boc_tach
import cscc_cad
from autocad_mcp import client, native_job, native_save
from autocad_mcp.backends.file_ipc import FileIPCBackend
from openpyxl import load_workbook


class Sym(str):
    pass


def read_lisp(text):
    text = re.sub(r'("(?:\\.|[^"\\])*")|;[^\n]*', lambda m: m[1] or "", text)
    tokens = re.findall(r'"(?:\\.|[^"\\])*"|[()\']|[^\s()\']+', text)

    def one():
        token = tokens.pop(0)
        if token == "(":
            items = []
            while tokens[0] != ")":
                items.append(one())
            tokens.pop(0)
            return items
        assert token != ")"
        if token == "'":
            return [Sym("quote"), one()]
        if token[0] == '"':
            return token[1:-1].replace("\\t", "\t").replace('\\"', '"').replace("\\\\", "\\")
        try:
            return int(token)
        except ValueError:
            return Sym(token.lower())

    forms = []
    while tokens:
        forms.append(one())
    return forms


class LispError(Exception):
    pass


class MiniLisp:
    """Biến động (dynamic scope), nil = None, cặp chấm = tuple 2 phần tử."""

    def __init__(self, functions):
        self.functions, self.stack = functions, [{}]

    def scope(self, name):
        return next((s for s in reversed(self.stack) if name in s), self.stack[0])

    def call(self, fn, args):
        if isinstance(fn, Sym):
            if fn not in self.functions:
                raise LispError(f"no function definition: {fn}")
            fn = self.functions[fn]
        if callable(fn):
            return fn(*args)
        params, body = fn
        names = [p for p in params if p != "/"]
        count = params.index("/") if "/" in params else len(params)
        if len(args) != count:
            raise LispError("too many/few arguments")
        self.stack.append(dict(zip(names, list(args) + [None] * (len(names) - count))))
        try:
            return self.body(body)
        finally:
            self.stack.pop()

    def body(self, forms):
        value = None
        for form in forms:
            value = self.eval(form)
        return value

    def eval(self, x):
        if isinstance(x, Sym):
            return None if x == "nil" else True if x == "t" else self.scope(x).get(x)
        if not isinstance(x, list):
            return x
        head, *rest = x
        if head == "quote":
            quoted = rest[0]
            if isinstance(quoted, list) and quoted and isinstance(quoted[0], list) and Sym(".") in quoted[0]:
                return [(q[0], q[2]) for q in quoted]
            return quoted
        if head == "defun":
            self.functions[rest[0]] = (rest[1], rest[2:])
            return rest[0]
        if head == "setq":
            for name, value in zip(rest[::2], rest[1::2]):
                result = self.scope(name)[name] = self.eval(value)
            return result
        if head == "if":
            branch = rest[1:2] if self.eval(rest[0]) is not None else rest[2:3]
            return self.body(branch)
        if head == "cond":
            for clause in rest:
                if self.eval(clause[0]) is not None:
                    return self.body(clause[1:])
            return None
        if head == "while":
            while self.eval(rest[0]) is not None:
                self.body(rest[1:])
            return None
        if head == "foreach":
            for item in self.eval(rest[1]) or []:
                self.stack.append({rest[0]: item})
                self.body(rest[2:])
                self.stack.pop()
            return None
        return self.call(head, [self.eval(a) for a in rest])


class CadError:
    pass


def insert(handle, layer, name, x, y, attributes=None):
    return {0: "INSERT", 5: handle, 8: layer, 2: "*U1", "name": name, "at": [x, y, 0.0],
                 "attributes": attributes or {}, 66: 1 if attributes else 0}


def line(handle, layer, p1, p2):
    return {0: "LINE", 5: handle, 8: layer, "length": math.dist(p1, p2), "ends": [[*p1, 0.0], [*p2, 0.0]]}


def run_lisp(path, entities, layers=(("0", 0, 7),), insunits=6, blocks=()):
    """Chạy cscc-boc-tach với các hàm AutoCAD giả, trả về Drawing."""
    lisp = MiniLisp({})
    tables = {"LAYER": [[(2, n), (70, f), (62, c)] for n, f, c in layers],
              "BLOCK": [[(2, n), (-2, subs[0])] for n, subs in blocks]}
    cursors, files = {}, []

    def tblnext(table, rewind=None):
        cursors[table] = 0 if rewind else cursors[table] + 1
        rows = tables[table]
        return rows[cursors[table]] if cursors[table] < len(rows) else None

    def entnext(sub):
        for _, subs in blocks:
            for i, item in enumerate(subs):
                if item is sub:
                    return subs[i + 1] if i + 1 < len(subs) else None

    def need(e, key):
        if e.get(key) is None:
            raise LispError("Automation Error")
        return e[key]

    def catch(fn, args):
        try:
            return lisp.call(fn, args or [])
        except LispError:
            return CadError()

    def fopen(name, mode):
        files.append(open(name, mode, encoding="ascii"))
        return files[-1]

    def truth(value):
        return True if value else None

    def assoc(k, pairs):
        return next((p for p in pairs if p[0] == k), None)

    lisp.functions.update({Sym(k): v for k, v in {
        "vl-load-com": lambda: None, "vl-catch-all-apply": catch,
        "vl-catch-all-error-p": lambda v: truth(isinstance(v, CadError)),
        "rtos": lambda x, mode, places: f"{x:.{places}f}", "itoa": lambda n: str(int(n)),
        # Bản mô phỏng của mcp-escape-string trong engine.
        "mcp-escape-string": lambda s: json.dumps(s)[1:-1],
        "car": lambda v: v[0] if v else None, "cadr": lambda v: v[1] if v else None,
        "cdr": lambda v: None if not v else v[1] if isinstance(v, tuple) else v[1:],
        "list": lambda *a: list(a), "strcat": lambda *a: "".join(a),
        "append": lambda *a: [x for part in a for x in (part or [])],
        "=": lambda a, b: truth(type(a) is type(b) and a == b), "<": lambda a, b: truth(a < b),
        ">": lambda a, b: truth(a > b), "+": lambda a, b: a + b, "1+": lambda a: a + 1,
        "*": lambda a, b: a * b, "max": max, "not": lambda v: truth(v is None),
        "member": lambda v, items: truth(v in items), "assoc": assoc,
        "write-line": lambda s, fp: fp.write(s + "\n") and s, "open": fopen, "close": lambda fp: fp.close(),
        "getvar": {"INSUNITS": insunits, "EXTMIN": [0.0, 0.0, 0.0], "EXTMAX": [100.0, 100.0, 0.0]}.get,
        "tblnext": tblnext, "entnext": entnext,
        "entget": lambda e: [(k, v) for k, v in e.items() if isinstance(k, int)],
        "ssget": lambda mode, flt: entities if flt == [(410, "Model")] and entities else None,
        "sslength": len, "ssname": lambda ss, i: ss[i],
        "vlax-ename->vla-object": lambda e: e,
        "vla-get-effectivename": lambda o: need(o, "name"),
        "vlax-get": lambda o, p: {"insertionpoint": need(o, "at")}[p],
        "vlax-property-available-p": lambda o, p: truth(p == "path" and "xref" in o),
        "vlax-invoke": lambda o, m: list(o["attributes"].items()) if m == "getattributes" else None,
        "vla-get-tagstring": lambda a: a[0], "vla-get-textstring": lambda a: a[1],
        "vlax-curve-getendparam": lambda e: need(e, "length"),
        "vlax-curve-getdistatparam": lambda e, p: p,
        "vlax-curve-getstartpoint": lambda e: need(e, "ends")[0],
        "vlax-curve-getendpoint": lambda e: need(e, "ends")[1],
        "vlax-curve-isclosed": lambda e: truth("area" in e), "vla-get-area": lambda e: need(e, "area"),
    }.items()})
    lisp.body(read_lisp(boc_tach.LISP.read_text(encoding="utf-8")))
    assert lisp.call(Sym("cscc-boc-tach"), [str(path)]) == len(entities)
    return boc_tach.parse(path.read_text(encoding="ascii"))


@pytest.fixture
def street(tmp_path):
    """Đơn vị m: 3 đèn (1 trùng), 2 đoạn cáp, 1 đường không đo được, 1 xref, 1 hatch."""
    return run_lisp(tmp_path / "a.txt", [
        insert("A1", "ĐÈN", "DEN_LED", 0.0, 0.0, {"CONGSUAT": "100W", "MÃ TRỤ": 'T"01'}),
        insert("A2", "ĐÈN", "DEN_LED", 30.0, 0.0, {"CONGSUAT": "150W"}),
        insert("A3", "ĐÈN", "DEN_LED", 30.0, 0.0, {"CONGSUAT": "150W"}),
        insert("A4", "TRU", "TRU 8M", 5.0, 5.0),
        {0: "INSERT", 5: "A5", 8: "TRU", 2: "HANG_TRU", "name": None, "at": [9.0, 9.0, 0.0], 70: 3, 71: 2},
        line("B1", "CAP_NGAM", (0.0, 0.0), (30.0, 40.0)),
        line("B2", "CAP_NGAM", (30.0, 40.0), (30.0, 65.5)),
        {0: "SPLINE", 5: "B3", 8: "CAP_NGAM"},
        insert("C1", "0", "NEN", 0.0, 0.0) | {"xref": 1},
        {0: "HATCH", 5: "D1", 8: "BO_VIA", "area": 12.5},
        {0: "TEXT", 5: "E1", 8: "0"},
    ], layers=[("0", 0, 7), ("CAP_NGAM", 1, 3), ("ĐÈN", 0, -2)],
        blocks=[("TRU 8M", [{0: "LINE"}, {0: "INSERT"}, {0: "INSERT"}]), ("DEN_LED", [{0: "CIRCLE"}])])


def test_lisp_reads_drawing(street):
    by = {e.handle: e for e in street.entities}
    assert by["A1"].name == "DEN_LED" and by["A1"].layer == "ĐÈN"
    assert by["A1"].attributes == {"CONGSUAT": "100W", "MÃ TRỤ": 'T"01'}
    assert by["A5"].name == "HANG_TRU" and by["A5"].count == 6
    assert by["B1"].length == 50 and by["B1"].end == (30, 40) and by["B3"].length is None
    assert by["C1"].kind == "XREF" and by["D1"].area == 12.5 and street.nested == {"TRU 8M": 2}


def test_totals_without_reference(street):
    rows, _ = boc_tach.compare(street.entities, None, 1.0, 1)
    assert {(r["hang_muc"], r["don_vi"]): r["ban_ve"] for r in rows} == {
        ("DEN_LED", "bộ"): 3, ("TRU 8M", "bộ"): 1, ("HANG_TRU", "bộ"): 6, ("CAP_NGAM", "m"): 75.5, ("BO_VIA", "m2"): 12.5}


def test_reference_table(street):
    rows, warnings = boc_tach.compare(street.entities, [
        {"hang_muc": "Đèn 150W", "khoi_luong": 1, "block": "den_*", "thuoc_tinh": {"congsuat": "150W"}},
        {"hang_muc": "Cáp", "khoi_luong": 76, "layer": ["CAP_NGAM"]},
        {"hang_muc": "Tủ", "khoi_luong": 2, "block": ["TU_DK"]},
    ], 1.0, 1)
    assert [(r["ban_ve"], r.get("ket_luan")) for r in rows[:3]] == [(2, "Bản vẽ nhiều hơn"), (75.5, "Khớp"), (0, "Bản vẽ ít hơn")]
    # Đèn 100W chưa gán vẫn phải hiện, nếu không sẽ sót khối lượng.
    assert ("DEN_LED", 1) in [(r["hang_muc"], r["ban_ve"]) for r in rows[3:]]
    assert any("Tủ" in w for w in warnings)
    _, warnings = boc_tach.compare(street.entities, [
        {"hang_muc": "A", "block": ["DEN*"]}, {"hang_muc": "B", "block": ["DEN_LED"]}], 1.0, 1)
    assert any("hai lần" in w for w in warnings)
    with pytest.raises(ValueError):
        boc_tach.compare(street.entities, [{"hang_muc": "Thiếu nguồn", "khoi_luong": 1}], 1.0, 1)


def test_warnings(street):
    text = "\n".join(boc_tach.inspect(street, street.entities))
    for part in ("1 đối tượng nghi vẽ trùng", "A3", "'CAP_NGAM' đang tắt", "'ĐÈN' đang tắt", "NEN", "B3", "'TRU 8M' chứa 2"):
        assert part in text


def test_units_are_never_guessed(street):
    assert boc_tach.metre_factor(street, None) == ("m", 1.0)
    street.insunits = 1
    with pytest.raises(ValueError, match="CAN_XAC_NHAN_DON_VI"):
        boc_tach.metre_factor(street, None)
    street.insunits, street.extents = 4, (600000, 1190000, 601000, 1191000)
    with pytest.raises(ValueError, match="VN-2000"):
        boc_tach.metre_factor(street, None)
    assert boc_tach.metre_factor(street, "m")[1] == 1.0
    rows, _ = boc_tach.compare(street.entities, None, 0.001, 1)
    assert next(r["ban_ve"] for r in rows if r["hang_muc"] == "CAP_NGAM") == 0.075  # 0.0755 làm tròn 3 số


def test_truncated_file_is_refused():
    with pytest.raises(ValueError):
        boc_tach.parse("U\t6\t0\t0\t1\t1\nEND\t5")


def test_tool_end_to_end_and_everything_else_is_locked(street, tmp_path, monkeypatch):
    for name in ("_worker_ready", "_dispatch_unlocked", "worker_transition"):
        monkeypatch.setattr(FileIPCBackend, name, getattr(FileIPCBackend, name))
    monkeypatch.setattr(native_job, "manage", native_job.manage)
    monkeypatch.setattr(native_save, "save_current", native_save.save_current)
    drawing = tmp_path / "Tuyến Lê Lợi.dwg"
    sent = []

    async def ready(self):
        self._worker_state = {"drawing": str(drawing)}

    async def send(self, command, params, timeout=None):
        from autocad_mcp.backends.base import CommandResult
        sent.append(command)
        if command == "execute-lisp":
            out = re.search(r'cscc-boc-tach "([^"]+)"', Path(params["code_file"]).read_text())[1]
            Path(out).write_text((tmp_path / "a.txt").read_text())
        return CommandResult(ok=True, payload="ok"), True

    monkeypatch.setattr(FileIPCBackend, "_dispatch_unlocked", send)
    server = pytest.importorskip("autocad_mcp.server").mcp
    monkeypatch.setattr(server._tool_manager, "_tools", dict(server._tool_manager._tools))
    cscc_cad.build_server()
    monkeypatch.setattr(FileIPCBackend, "_worker_ready", ready)
    backend = FileIPCBackend()
    backend._ipc_dir = tmp_path
    monkeypatch.setattr(client, "_backend", backend)

    def call(tool, **arguments):
        result = asyncio.run(server.call_tool(tool, arguments))
        content = result[0] if isinstance(result, tuple) else result
        return json.loads(content[0].text)

    answer = call("boc_tach_khoi_luong", bang_doi_chieu=[{"hang_muc": "=Đèn", "khoi_luong": 3, "block": ["DEN_LED"]}])
    assert answer["ok"] and answer["bang"][0]["ket_luan"] == "Khớp" and answer["canh_bao"]
    book = load_workbook(answer["file"])
    assert book.sheetnames == ["Đối chiếu", "Cảnh báo", "Thuộc tính block", "Chi tiết"]
    assert book["Đối chiếu"]["B6"].data_type == "s" and book["Đối chiếu"]["E6"].value == 3
    assert book["Đối chiếu"]["G6"].value.startswith("=IF(") and book["Chi tiết"].max_row == 10
    assert Path(answer["file"]).parent == tmp_path and not list(tmp_path.glob("boc-tach-*"))

    sent.clear()
    assert call("layer", operation="list")["ok"]
    blocked = [
        ("drawing", dict(operation="create")), ("drawing", dict(operation="save")),
        ("drawing", dict(operation="save", data={"path": "D:\\b.dwg"})), ("drawing", dict(operation="purge")),
        ("drawing", dict(operation="undo")), ("entity", dict(operation="create_line", x1=0, y1=0, x2=1, y2=1)),
        ("entity", dict(operation="erase", entity_id="A1")), ("layer", dict(operation="create", data={"name": "X"})),
        ("system", dict(operation="execute_lisp", data={"code": '(command "_.ERASE" "_ALL" "")'})),
        ("system", dict(operation="worker", data={"action": "renew"})), ("system", dict(operation="job", data={})),
    ]
    monkeypatch.setattr("autocad_mcp.config.detect_backend", lambda: "file_ipc")
    for tool, arguments in blocked:
        assert "CHI_DOC" in json.dumps(call(tool, **arguments), ensure_ascii=False), (tool, arguments)
    assert sent == ["layer-list"]
    assert not (tmp_path / "pcad-handoff.json").exists()
