"""Kiểm thử không cần Windows/AutoCAD: một luồng Python đóng vai worker LISP theo đúng giao thức tệp.

    uv run --project <thư mục engine đã giải nén> --with pytest --with openpyxl pytest MCP-CSCC
"""

import asyncio
import json
import re
import sys
import threading
import time
import types

import pytest

import cscc_cad
from autocad_mcp.backends.file_ipc import FileIPCBackend
from autocad_mcp.build import LOADED
from autocad_mcp.ipc_protocol import paths, publish, read_json
from autocad_mcp.worker import session_paths

DRAWING = "D:\\BanVe\\Tuyen 1.dwg"


class FakeAutoCAD:
    """Nhận PostCommand như Document của AutoCAD rồi chạy vòng lặp của mcp_worker.lsp."""

    def __init__(self, directory):
        self.directory, self.posts, self.commands = directory, [], []
        self.refuse, self.stop, self.crash = None, False, False
        self.threads = []

    def PostCommand(self, text):
        self.posts.append(text)
        session = re.search(r'mcp-worker-run "([0-9a-f]{32})"', text)[1]
        thread = threading.Thread(target=self.work, args=(session,), daemon=True)
        self.threads.append(thread)
        thread.start()

    def beat(self, files, session, state, reason=""):
        self.sequence += 1
        publish(files[f"heartbeat{self.sequence % 2}"], dict(
            worker_protocol=1, session=session, sequence=self.sequence, state=state, reason=reason,
            drawing=DRAWING, writestat=1, dbmod=0, cmdactive=0, build=LOADED["sha256"]))

    def work(self, session):
        self.sequence = 0
        files = session_paths(self.directory, session)
        if self.refuse:
            return self.beat(files, session, "stopped", self.refuse)
        publish(files["lock"], read_json(files["manifest"]))
        while not self.stop:
            if self.crash:
                return
            self.beat(files, session, "idle")
            try:
                request = read_json(self.directory / "pcad-pending.json")
                box = paths(self.directory, request["request_id"])
                box["ready"].rename(box["claimed"])
            except (OSError, ValueError):
                time.sleep(0.02)
                continue
            assert request["worker_session"] == session
            assert request["expected_drawing"] == "D:/BANVE/TUYEN 1.DWG"
            self.commands.append(request["command"])
            publish(box["result"], dict(request_id=request["request_id"], ok=True, payload={"n": len(self.commands)}))
        self.beat(files, session, "stopped", "NATIVE_INTERRUPTION")
        files["lock"].unlink()

    def esc(self):
        self.stop = True
        self.threads[-1].join()
        self.stop = False


@pytest.fixture
def cad(tmp_path, monkeypatch):
    acad = FakeAutoCAD(tmp_path)
    acad.drawing = DRAWING
    monkeypatch.setattr(FileIPCBackend, "_worker_ready", FileIPCBackend._worker_ready)
    monkeypatch.setattr(cscc_cad, "refresh_window", lambda backend: None)
    monkeypatch.setattr(cscc_cad, "com_document", lambda hwnd: (acad, acad.drawing))
    cscc_cad.install_hook()
    acad.backend = FileIPCBackend()
    acad.backend._ipc_dir = tmp_path
    yield acad
    acad.stop = True


def ping(cad):
    return asyncio.run(cad.backend._dispatch("ping", {}))


def test_starts_once_then_reuses_worker(cad):
    assert ping(cad).ok and ping(cad).ok
    assert len(cad.posts) == 1 and cad.commands == ["ping", "ping"]


def test_restarts_after_esc(cad):
    assert ping(cad).ok
    cad.esc()
    assert ping(cad).ok
    assert len(cad.posts) == 2


def test_crash_leaves_lock_and_is_recovered(cad, monkeypatch):
    assert ping(cad).ok
    cad.crash = True
    cad.threads[-1].join()
    cad.crash = False
    monkeypatch.setattr(cscc_cad, "DEAD_HEARTBEAT_S", 0.3)
    time.sleep(0.5)
    assert ping(cad).ok
    assert len(cad.posts) == 2 and list(cad.directory.glob("pcad-worker.lock.dead-*"))


def test_unsaved_drawing_is_refused_before_posting(cad):
    cad.drawing = ""
    result = ping(cad)
    assert not result.ok and "Ctrl+S" in result.error and not cad.posts


def test_stop_reason_is_reported(cad):
    cad.refuse = "DRAWING_READ_ONLY"
    assert "chỉ đọc" in ping(cad).error


def test_running_worker_with_old_heartbeat_is_not_dead(tmp_path):
    session = "a" * 32
    files = session_paths(tmp_path, session)
    publish(files["lock"], {"session": session})
    publish(files["heartbeat1"], dict(worker_protocol=1, session=session, sequence=1, state="running"))
    import os
    os.utime(files["heartbeat1"], (1, 1))
    cscc_cad.retire_dead_lock(tmp_path)
    assert files["lock"].exists()


def fake_com(monkeypatch, app):
    class ComError(Exception):
        pass

    client = types.ModuleType("win32com.client")
    client.GetActiveObject = app
    package = types.ModuleType("win32com")
    package.client = client
    com = types.ModuleType("pythoncom")
    com.CoInitialize, com.com_error = (lambda: None), ComError
    for name, module in (("win32com", package), ("win32com.client", client), ("pythoncom", com)):
        monkeypatch.setitem(sys.modules, name, module)
    return ComError


def acad_app(quiet=True, hwnd=7):
    return types.SimpleNamespace(HWND=hwnd, ActiveDocument=types.SimpleNamespace(FullName=DRAWING),
                                 GetAcadState=lambda: types.SimpleNamespace(IsQuiescent=quiet))


def test_com_retries_then_checks_busy_and_window(monkeypatch):
    answers = []

    def connect(_):
        value = answers.pop(0)
        if value is None:
            raise error("rejected")
        return value

    error = fake_com(monkeypatch, connect)
    answers[:] = [None, acad_app()]
    assert cscc_cad.com_document(7)[1] == DRAWING
    answers[:] = [acad_app(quiet=False)]
    with pytest.raises(RuntimeError, match="Esc"):
        cscc_cad.com_document(7)
    answers[:] = [acad_app(hwnd=8)]
    with pytest.raises(RuntimeError, match="nhiều AutoCAD"):
        cscc_cad.com_document(7)


def test_config_keeps_other_servers(tmp_path, monkeypatch, capsys):
    roaming, local = tmp_path / "Roaming", tmp_path / "Local"
    store = local / "Packages/Claude_abc/LocalCache/Roaming/Claude/claude_desktop_config.json"
    (local / "Packages/Claude_abc").mkdir(parents=True)
    normal = roaming / "Claude/claude_desktop_config.json"
    normal.parent.mkdir(parents=True)
    before = {"theme": "tối", "mcpServers": {"rdsic-autocad": {"command": "x", "args": ["-m", "autocad_mcp"]}}}
    normal.write_text(json.dumps(before), encoding="utf-8-sig")
    monkeypatch.setenv("APPDATA", str(roaming))
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    monkeypatch.setattr(cscc_cad, "ROOT", tmp_path)
    cscc_cad.install()
    assert "rdsic-autocad" in capsys.readouterr().out
    assert cscc_cad.SERVER_NAME in json.loads(store.read_text(encoding="utf-8"))["mcpServers"]
    assert len(json.loads(normal.read_text(encoding="utf-8"))["mcpServers"]) == 2
    cscc_cad.install()
    assert len(list(normal.parent.glob("*.bak"))) == 1  # cài lại không đổi gì thì không ghi
    cscc_cad.uninstall()
    assert json.loads(normal.read_text(encoding="utf-8")) == before


def test_broken_config_is_left_alone(tmp_path):
    file = tmp_path / "claude_desktop_config.json"
    file.write_text("{hỏng", encoding="utf-8")
    with pytest.raises(SystemExit):
        cscc_cad.edit_config(file, {"command": "x"})
    assert file.read_text(encoding="utf-8") == "{hỏng"


def test_unlock_needs_autocad_closed(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTOCAD_MCP_IPC_DIR", str(tmp_path))
    pending = tmp_path / "pcad-pending.json"
    pending.write_text("{}")
    monkeypatch.setattr(cscc_cad, "autocad_running", lambda: True)
    with pytest.raises(SystemExit):
        cscc_cad.unlock()
    assert pending.exists()
    monkeypatch.setattr(cscc_cad, "autocad_running", lambda: False)
    cscc_cad.unlock()
    assert not pending.exists() and list(tmp_path.glob("da-go-ket-*/pcad-pending.json"))
