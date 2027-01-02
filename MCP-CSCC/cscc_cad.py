"""MCP-CSCC: nối Claude với AutoCAD, dùng cá nhân.

Engine là dự án mã nguồn mở autocad-mcp (MIT, puran-water), giữ nguyên trong thư mục engine.
Tệp này thêm: chế độ chỉ đọc (kỹ sư vẽ, Claude chỉ phân tích), bóc tách khối lượng (boc_tach.py),
tự khởi động worker LISP trong bản vẽ đang mở, đăng ký với Claude Desktop, gỡ kẹt.

    python cscc_cad.py            chạy MCP server (Claude tự gọi)
    python cscc_cad.py install    đăng ký với Claude Desktop
    python cscc_cad.py uninstall  gỡ đăng ký
    python cscc_cad.py check      kiểm tra kết nối
    python cscc_cad.py unlock     dọn lệnh bị kẹt (phải tắt AutoCAD trước)
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SERVER_NAME = "cscc-autocad"
START_TIMEOUT_S = 30
DEAD_HEARTBEAT_S = 15  # worker rảnh báo nhịp 4 lần/giây; im quá mức này coi như đã chết
COM_RETRY_S = 5

os.environ.setdefault("AUTOCAD_MCP_BACKEND", "file_ipc")
# Không đặt trong AppData: Claude bản Microsoft Store chuyển hướng AppData, AutoCAD sẽ không thấy tệp.
os.environ.setdefault("AUTOCAD_MCP_IPC_DIR", str(ROOT / "ipc"))

STOP_REASONS = {
    "DRAWING_READ_ONLY": "bản vẽ đang mở ở chế độ chỉ đọc",
    "AUTOCAD_COMMAND_ACTIVE": "AutoCAD đang chạy dở một lệnh, bấm Esc rồi thử lại",
    "DRAWING_IDENTITY_MISMATCH": "bạn vừa chuyển sang bản vẽ khác, thử lại",
}


# --- Tự khởi động worker ---------------------------------------------------


def com_document(hwnd):
    """Bản vẽ đang mở của đúng cửa sổ AutoCAD hwnd, khi AutoCAD đang rảnh."""
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    deadline = time.monotonic() + COM_RETRY_S
    while True:
        try:
            app = win32com.client.GetActiveObject("AutoCAD.Application")
            if int(app.HWND) & 0xFFFFFFFF != int(hwnd) & 0xFFFFFFFF:
                raise RuntimeError("Đang mở nhiều AutoCAD cùng lúc: chỉ để lại một cửa sổ AutoCAD.")
            busy = not app.GetAcadState().IsQuiescent
            doc = app.ActiveDocument
            drawing = str(doc.FullName or "")
        except (pythoncom.com_error, AttributeError) as exc:
            # AutoCAD bận thì từ chối COM tạm thời, thử lại vài giây.
            if time.monotonic() >= deadline:
                raise RuntimeError(
                    "Không điều khiển được AutoCAD qua COM. Kiểm tra: AutoCAD bản đầy đủ (không phải LT), "
                    "không chạy bằng quyền Administrator, không có hộp thoại đang mở. "
                    f"Chi tiết: {exc}"
                ) from exc
            time.sleep(0.25)
            continue
        if busy:
            raise RuntimeError("AutoCAD đang chạy dở một lệnh: bấm Esc trong AutoCAD rồi thử lại.")
        return doc, drawing


def start_worker(directory: Path, hwnd) -> str:
    """Tạo phiên và gửi lệnh khởi động vào bản vẽ đang mở. Gọi khi đang giữ khoá IPC."""
    from autocad_mcp.config import LISP_DIR
    from autocad_mcp.worker import normalize_drawing, prepare
    from autocad_mcp.worker_control import bootstrap

    doc, drawing = com_document(hwnd)
    try:
        normalize_drawing(drawing)
    except ValueError:
        raise RuntimeError(
            "Bản vẽ đang mở phải là tệp .dwg đã lưu trên ổ đĩa (vd D:\\BanVe\\tuyen-1.dwg): "
            "bấm Ctrl+S để lưu rồi thử lại."
        ) from None
    retire_dead_lock(directory)
    manifest = prepare(directory, drawing)
    doc.PostCommand(bootstrap(manifest["session"], LISP_DIR, directory, manifest["build"]))
    return manifest["session"]


def live_session(directory: Path) -> str | None:
    """Phiên đang giữ khoá và còn sống; None nếu chưa có hoặc đã chết."""
    from autocad_mcp.worker import discover, observe

    try:
        session = discover(directory)
    except RuntimeError:
        return None
    state = observe(directory, session)
    if state.get("state") == "running":
        return session  # lệnh dài không báo nhịp; không được coi là chết
    if state.get("state") != "idle" or state["heartbeat_age_s"] > DEAD_HEARTBEAT_S:
        return None
    return session


def retire_dead_lock(directory: Path):
    """Cất khoá của worker đã chết (AutoCAD tắt đột ngột). Nếu nó sống lại, nó chỉ tự dừng:
    mọi lệnh đều ghi mã phiên nên không chạy hai lần."""
    lock = directory / "pcad-worker.lock.json"
    if lock.exists() and live_session(directory) is None:
        lock.replace(directory / f"pcad-worker.lock.dead-{time.time_ns()}.json")


def refresh_window(backend):
    """AutoCAD có thể đã được mở lại từ lần gọi trước."""
    import win32gui

    if backend._hwnd and win32gui.IsWindow(backend._hwnd):
        return
    from autocad_mcp.backends.file_ipc import find_autocad_window
    from autocad_mcp.screenshot import Win32ScreenshotProvider

    backend._hwnd = find_autocad_window()
    if not backend._hwnd:
        raise RuntimeError("Chưa thấy AutoCAD: mở AutoCAD và một bản vẽ .dwg rồi thử lại.")
    backend._screenshot_provider = Win32ScreenshotProvider(backend._hwnd)


async def ensure_worker(backend):
    from autocad_mcp.worker import observe

    refresh_window(backend)
    directory = backend._ipc_dir
    backend._worker_session = live_session(directory)
    if backend._worker_session:
        return
    started = start_worker(directory, backend._hwnd)
    deadline = time.monotonic() + START_TIMEOUT_S
    while time.monotonic() < deadline:
        # Có thể là phiên gửi từ lần trước vừa kịp chạy, không nhất thiết là `started`.
        backend._worker_session = live_session(directory)
        if backend._worker_session:
            return
        state = observe(directory, started)
        if state.get("state") == "stopped":
            reason = str(state.get("reason"))
            raise RuntimeError(f"Không khởi động được trong AutoCAD: {STOP_REASONS.get(reason, reason)}.")
        await asyncio.sleep(0.2)
    raise RuntimeError(
        "AutoCAD chưa phản hồi: đóng hộp thoại đang mở, bấm Esc, xem dòng lệnh AutoCAD có báo lỗi không, rồi thử lại."
    )


def install_hook():
    from autocad_mcp.backends.file_ipc import FileIPCBackend

    original = FileIPCBackend._worker_ready

    async def worker_ready(self):
        await ensure_worker(self)
        await original(self)

    FileIPCBackend._worker_ready = worker_ready


# --- Chỉ đọc: kỹ sư vẽ, Claude phân tích -------------------------------------

READ_COMMANDS = {
    "ping", "drawing-info", "drawing-get-variables", "entity-list", "entity-count", "entity-get",
    "layer-list", "block-list", "block-get-attributes", "zoom-extents", "zoom-window",
}
READ_ONLY = "CHI_DOC: bản vẽ do kỹ sư vẽ; Claude chỉ đọc, phân tích và bóc tách khối lượng, không vẽ, sửa hay lưu."
INSTRUCTIONS = (
    "Bản vẽ do kỹ sư vẽ. Bạn chỉ đọc, phân tích và bóc tách khối lượng từ bản vẽ đang mở; mọi lệnh tạo, vẽ, "
    "sửa, lưu, in và execute_lisp đều bị khoá. Muốn cộng số liệu hoặc xuất file đối chiếu thì dùng "
    "boc_tach_khoi_luong, không tự cộng tay. Nếu bản vẽ cần sửa, hãy nói kỹ sư sửa gì, ở đâu."
)


def lock_read_only():
    """Mọi lệnh tới AutoCAD đều đi qua _dispatch_unlocked, nên khoá ở đó là đủ cho mọi công cụ."""
    import boc_tach
    from autocad_mcp import native_job, native_save
    from autocad_mcp.backends.base import CommandResult
    from autocad_mcp.backends.file_ipc import FileIPCBackend

    dispatch = FileIPCBackend._dispatch_unlocked

    async def read_only_dispatch(self, command, params, timeout=None):
        if command not in READ_COMMANDS and not boc_tach.is_own_script(command, params):
            raise RuntimeError(READ_ONLY)
        return await dispatch(self, command, params, timeout)

    async def no_save(*args, **kwargs):  # chặn sớm: các bước lưu ghi tệp trung gian trước khi gửi lệnh
        return CommandResult(ok=False, error=READ_ONLY)

    async def no_job(data):
        raise RuntimeError(READ_ONLY)

    FileIPCBackend._dispatch_unlocked = read_only_dispatch
    FileIPCBackend.worker_transition = no_save
    native_save.save_current = no_save
    native_job.manage = no_job


def build_server():
    import boc_tach
    from autocad_mcp.server import mcp
    from mcp.types import ToolAnnotations

    install_hook()
    lock_read_only()
    mcp._mcp_server.instructions = INSTRUCTIONS
    mcp.remove_tool("pid")  # sơ đồ đường ống, không dùng cho chiếu sáng
    # readOnlyHint=False vì công cụ ghi file Excel; bản vẽ không bị đụng tới.
    mcp.add_tool(boc_tach.boc_tach_khoi_luong, structured_output=False,
                 annotations=ToolAnnotations(title="Bóc tách khối lượng, xuất file đối chiếu",
                                             readOnlyHint=False, destructiveHint=False))


def serve():
    from autocad_mcp.server import main

    build_server()
    main()


# --- Đăng ký với Claude Desktop ---------------------------------------------


def config_files() -> list[Path]:
    """Bản cài thường và bản Microsoft Store lưu cấu hình ở hai chỗ khác nhau."""
    normal = Path(os.environ["APPDATA"]) / "Claude"
    packages = Path(os.environ["LOCALAPPDATA"]) / "Packages"
    folders = [p / "LocalCache" / "Roaming" / "Claude"
               for pattern in ("Claude_*", "Anthropic.Claude_*") for p in packages.glob(pattern)]
    if normal.is_dir() or not folders:
        folders.append(normal)
    return [folder / "claude_desktop_config.json" for folder in folders]


def edit_config(file: Path, entry: dict | None) -> bool:
    """Thêm (hoặc gỡ khi entry=None) đúng một mục, giữ nguyên các mục khác. Trả True nếu có đổi."""
    text = file.read_text(encoding="utf-8-sig") if file.exists() else ""
    try:
        config = json.loads(text) if text.strip() else {}
        servers = config.setdefault("mcpServers", {})
        current = servers.get(SERVER_NAME)
    except (ValueError, AttributeError) as exc:
        raise SystemExit(f"Tệp cấu hình Claude bị lỗi, chưa sửa gì: {file}\n{exc}") from exc
    if current == entry:
        return False
    if entry is None:
        del servers[SERVER_NAME]
    else:
        servers[SERVER_NAME] = entry
    file.parent.mkdir(parents=True, exist_ok=True)
    if text:
        backup = file.with_name(f"{file.stem}.cscc-{time.strftime('%Y%m%d-%H%M%S')}.bak")
        backup.write_text(text, encoding="utf-8")
    temporary = file.with_suffix(".cscc-tmp")
    temporary.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(file)
    return True


def other_autocad_servers(file: Path) -> list[str]:
    servers = json.loads(file.read_text(encoding="utf-8-sig")).get("mcpServers", {})
    return [name for name, value in servers.items()
            if name != SERVER_NAME and "autocad_mcp" in json.dumps(value)]


def install():
    (ROOT / "ipc").mkdir(exist_ok=True)
    entry = {"command": sys.executable, "args": [str(ROOT / "cscc_cad.py")]}
    for file in config_files():
        changed = edit_config(file, entry)
        print(("Đã đăng ký: " if changed else "Đã có sẵn: ") + str(file))
        for name in other_autocad_servers(file):
            print(f"LƯU Ý: Claude còn kết nối AutoCAD khác tên '{name}'. Tắt hoặc gỡ nó để hai bên không giành nhau bản vẽ.")
    print("\nXong. Thoát hẳn Claude (chuột phải biểu tượng ở khay đồng hồ > Quit) rồi mở lại.")


def uninstall():
    for file in config_files():
        if file.exists() and edit_config(file, None):
            print(f"Đã gỡ khỏi: {file}")


# --- Kiểm tra, gỡ kẹt -------------------------------------------------------


def autocad_running() -> bool:
    output = subprocess.run(["tasklist", "/fo", "csv", "/nh"], capture_output=True, check=True).stdout.lower()
    return b'"acad.exe"' in output or b'"acadlt.exe"' in output


def check():
    from autocad_mcp.backends.file_ipc import find_autocad_window
    from autocad_mcp.desktop import inspect_pending

    for file in config_files():
        found = file.exists() and SERVER_NAME in json.loads(file.read_text(encoding="utf-8-sig")).get("mcpServers", {})
        print(f"Claude  : {'đã đăng ký' if found else 'CHƯA đăng ký'} - {file}")
    directory = Path(os.environ["AUTOCAD_MCP_IPC_DIR"])
    print("Lệnh kẹt:", "CÓ - tắt AutoCAD rồi chọn mục Gỡ kẹt" if inspect_pending(directory)["pending"] else "không")
    hwnd = find_autocad_window()
    if not hwnd:
        print("AutoCAD : chưa mở, hoặc chưa mở bản vẽ .dwg")
    elif live_session(directory):
        print("AutoCAD : đang nối với Claude")
    else:
        print("AutoCAD : sẵn sàng -", com_document(hwnd)[1] or "bản vẽ CHƯA LƯU, bấm Ctrl+S trước")


def unlock():
    """Khi AutoCAD đã tắt thì chắc chắn không còn lệnh nào đang chạy; cất tệp kẹt, không xoá."""
    from autocad_mcp.desktop import ipc_lease

    if autocad_running():
        raise SystemExit("Lưu bản vẽ và tắt hẳn AutoCAD trước, rồi chạy lại mục này.")
    directory = Path(os.environ["AUTOCAD_MCP_IPC_DIR"])
    with ipc_lease(directory):
        stuck = [directory / name for name in ("pcad-pending.json", "pcad-worker.lock.json", "pcad-handoff.json")]
        stuck = [file for file in stuck if file.exists()]
        if not stuck:
            print("Không có gì bị kẹt.")
            return
        archive = directory / f"da-go-ket-{time.strftime('%Y%m%d-%H%M%S')}"
        archive.mkdir()
        for file in stuck:
            file.replace(archive / file.name)
    print(f"Đã gỡ kẹt ({len(stuck)} tệp, cất ở {archive}). Mở lại bản vẽ và thử lại.")


def main():
    commands = {"install": install, "uninstall": uninstall, "check": check, "unlock": unlock}
    if len(sys.argv) == 1:
        serve()
        return
    if len(sys.argv) != 2 or sys.argv[1] not in commands:
        raise SystemExit(__doc__)
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        commands[sys.argv[1]]()
    except RuntimeError as exc:
        raise SystemExit(str(exc)) from exc


if __name__ == "__main__":
    main()
