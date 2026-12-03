"""Cross-platform ConPTY / PTY bridge process controlled over JSON-line stdin/stdout."""

import base64
import json
import os
import sys
import threading

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016
    EXTENDED_STARTUPINFO_PRESENT = 0x00080000
    STARTF_USESTDHANDLES = 0x00000100
    HANDLE_FLAG_INHERIT = 0x00000001
    WAIT_OBJECT_0 = 0x00000000
    INFINITE = 0xFFFFFFFF

    class COORD(ctypes.Structure):
        _fields_ = [("X", wintypes.SHORT), ("Y", wintypes.SHORT)]

    class STARTUPINFOW(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("lpReserved", wintypes.LPWSTR),
            ("lpDesktop", wintypes.LPWSTR),
            ("lpTitle", wintypes.LPWSTR),
            ("dwX", wintypes.DWORD),
            ("dwY", wintypes.DWORD),
            ("dwXSize", wintypes.DWORD),
            ("dwYSize", wintypes.DWORD),
            ("dwXCountChars", wintypes.DWORD),
            ("dwYCountChars", wintypes.DWORD),
            ("dwFillAttribute", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("wShowWindow", wintypes.WORD),
            ("cbReserved2", wintypes.WORD),
            ("lpReserved2", ctypes.POINTER(wintypes.BYTE)),
            ("hStdInput", wintypes.HANDLE),
            ("hStdOutput", wintypes.HANDLE),
            ("hStdError", wintypes.HANDLE),
        ]

    class STARTUPINFOEXW(ctypes.Structure):
        _fields_ = [
            ("StartupInfo", STARTUPINFOW),
            ("lpAttributeList", ctypes.c_void_p),
        ]

    class PROCESS_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("hProcess", wintypes.HANDLE),
            ("hThread", wintypes.HANDLE),
            ("dwProcessId", wintypes.DWORD),
            ("dwThreadId", wintypes.DWORD),
        ]

    kernel32.CreatePipe.argtypes = [
        ctypes.POINTER(wintypes.HANDLE),
        ctypes.POINTER(wintypes.HANDLE),
        ctypes.c_void_p,
        wintypes.DWORD,
    ]
    kernel32.CreatePipe.restype = wintypes.BOOL

    kernel32.CreatePseudoConsole.argtypes = [
        COORD,
        wintypes.HANDLE,
        wintypes.HANDLE,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.HANDLE),
    ]
    kernel32.CreatePseudoConsole.restype = ctypes.c_long

    kernel32.ResizePseudoConsole.argtypes = [wintypes.HANDLE, COORD]
    kernel32.ResizePseudoConsole.restype = ctypes.c_long

    kernel32.ClosePseudoConsole.argtypes = [wintypes.HANDLE]
    kernel32.ClosePseudoConsole.restype = None

    kernel32.InitializeProcThreadAttributeList.argtypes = [
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.POINTER(ctypes.c_size_t),
    ]
    kernel32.InitializeProcThreadAttributeList.restype = wintypes.BOOL

    kernel32.UpdateProcThreadAttribute.argtypes = [
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.c_size_t,
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_void_p,
        ctypes.c_void_p,
    ]
    kernel32.UpdateProcThreadAttribute.restype = wintypes.BOOL

    kernel32.DeleteProcThreadAttributeList.argtypes = [ctypes.c_void_p]
    kernel32.DeleteProcThreadAttributeList.restype = None

    kernel32.CreateProcessW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.LPWSTR,
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.BOOL,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.LPCWSTR,
        ctypes.c_void_p,
        ctypes.POINTER(PROCESS_INFORMATION),
    ]
    kernel32.CreateProcessW.restype = wintypes.BOOL

    kernel32.ReadFile.argtypes = [
        wintypes.HANDLE,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.c_void_p,
    ]
    kernel32.ReadFile.restype = wintypes.BOOL

    kernel32.WriteFile.argtypes = [
        wintypes.HANDLE,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.c_void_p,
    ]
    kernel32.WriteFile.restype = wintypes.BOOL

    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    kernel32.GetExitCodeProcess.restype = wintypes.BOOL
    kernel32.TerminateProcess.argtypes = [wintypes.HANDLE, ctypes.c_uint]
    kernel32.TerminateProcess.restype = wintypes.BOOL


def emit_event(payload: dict) -> None:
    line = json.dumps(payload, ensure_ascii=False) + "\n"
    sys.stdout.write(line)
    sys.stdout.flush()


def run_windows_conpty(shell_cmd: str, cwd: str, cols: int, rows: int) -> int:
    in_read = wintypes.HANDLE()
    in_write = wintypes.HANDLE()
    out_read = wintypes.HANDLE()
    out_write = wintypes.HANDLE()

    if not kernel32.CreatePipe(ctypes.byref(in_read), ctypes.byref(in_write), None, 0):
        raise OSError(f"CreatePipe(stdin) failed: {ctypes.get_last_error()}")
    if not kernel32.CreatePipe(ctypes.byref(out_read), ctypes.byref(out_write), None, 0):
        raise OSError(f"CreatePipe(stdout) failed: {ctypes.get_last_error()}")

    hpc = wintypes.HANDLE()
    hr = kernel32.CreatePseudoConsole(COORD(cols, rows), in_read, out_write, 0, ctypes.byref(hpc))
    if hr != 0:
        raise OSError(f"CreatePseudoConsole failed: HRESULT={hr:#x}")

    # Handles duplicated by ConPTY; close child-side ends in parent
    kernel32.CloseHandle(in_read)
    kernel32.CloseHandle(out_write)

    attr_size = ctypes.c_size_t(0)
    kernel32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(attr_size))
    attr_buf = ctypes.create_string_buffer(attr_size.value)
    if not kernel32.InitializeProcThreadAttributeList(attr_buf, 1, 0, ctypes.byref(attr_size)):
        raise OSError(f"InitializeProcThreadAttributeList failed: {ctypes.get_last_error()}")

    if not kernel32.UpdateProcThreadAttribute(
        attr_buf,
        0,
        PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
        hpc.value,
        ctypes.sizeof(wintypes.HANDLE),
        None,
        None,
    ):
        raise OSError(f"UpdateProcThreadAttribute failed: {ctypes.get_last_error()}")

    si = STARTUPINFOEXW()
    si.StartupInfo.cb = ctypes.sizeof(STARTUPINFOEXW)
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES
    si.lpAttributeList = ctypes.cast(attr_buf, ctypes.c_void_p)
    pi = PROCESS_INFORMATION()

    cmd_buf = ctypes.create_unicode_buffer(shell_cmd)
    created = kernel32.CreateProcessW(
        None,
        cmd_buf,
        None,
        None,
        False,
        EXTENDED_STARTUPINFO_PRESENT,
        None,
        cwd,
        ctypes.byref(si),
        ctypes.byref(pi),
    )
    kernel32.DeleteProcThreadAttributeList(attr_buf)
    if not created:
        kernel32.ClosePseudoConsole(hpc)
        raise OSError(f"CreateProcessW failed: {ctypes.get_last_error()}")

    emit_event({"type": "ready", "pid": int(pi.dwProcessId)})

    def _read_pty_output():
        buf = ctypes.create_string_buffer(4096)
        bytes_read = wintypes.DWORD(0)
        while True:
            ok = kernel32.ReadFile(out_read, buf, 4096, ctypes.byref(bytes_read), None)
            if not ok or bytes_read.value == 0:
                break
            chunk = bytes(buf.raw[: bytes_read.value])
            emit_event({"type": "data", "b64": base64.b64encode(chunk).decode("ascii")})

    reader_thread = threading.Thread(target=_read_pty_output, daemon=True)
    reader_thread.start()

    def _read_control_stdin():
        # Use readline() instead of `for line in sys.stdin:` so pipe input is not read-ahead buffered.
        while True:
            raw_line = sys.stdin.readline()
            if not raw_line:
                break
            raw_line = raw_line.strip()
            if not raw_line:
                continue
            try:
                msg = json.loads(raw_line)
            except json.JSONDecodeError:
                continue
            mtype = msg.get("type")
            if mtype == "input":
                raw_bytes = base64.b64decode(msg.get("b64") or "") if msg.get("b64") else str(msg.get("data") or "").encode("utf-8")
                if raw_bytes:
                    written = wintypes.DWORD(0)
                    kernel32.WriteFile(in_write, raw_bytes, len(raw_bytes), ctypes.byref(written), None)
            elif mtype == "resize":
                new_cols = max(20, min(300, int(msg.get("cols") or 80)))
                new_rows = max(5, min(120, int(msg.get("rows") or 24)))
                kernel32.ResizePseudoConsole(hpc, COORD(new_cols, new_rows))
            elif mtype == "kill":
                kernel32.TerminateProcess(pi.hProcess, 1)
                break

    ctrl_thread = threading.Thread(target=_read_control_stdin, daemon=True)
    ctrl_thread.start()

    kernel32.WaitForSingleObject(pi.hProcess, INFINITE)
    exit_code = wintypes.DWORD(0)
    kernel32.GetExitCodeProcess(pi.hProcess, ctypes.byref(exit_code))

    kernel32.ClosePseudoConsole(hpc)
    kernel32.CloseHandle(in_write)
    kernel32.CloseHandle(out_read)
    kernel32.CloseHandle(pi.hThread)
    kernel32.CloseHandle(pi.hProcess)
    reader_thread.join(timeout=1.0)
    emit_event({"type": "exit", "code": int(exit_code.value)})
    return int(exit_code.value)


def run_posix_pty(shell_cmd: str, cwd: str, cols: int, rows: int) -> int:
    import pty
    import shlex
    import signal

    pid, master_fd = pty.fork()
    if pid == 0:
        os.chdir(cwd)
        argv = shlex.split(shell_cmd)
        os.execvp(argv[0], argv)
    emit_event({"type": "ready", "pid": pid})

    def _read_master():
        while True:
            try:
                data = os.read(master_fd, 4096)
                if not data:
                    break
                emit_event({"type": "data", "b64": base64.b64encode(data).decode("ascii")})
            except OSError:
                break

    reader = threading.Thread(target=_read_master, daemon=True)
    reader.start()

    for raw_line in sys.stdin:
        raw_line = raw_line.strip()
        if not raw_line:
            continue
        try:
            msg = json.loads(raw_line)
        except json.JSONDecodeError:
            continue
        mtype = msg.get("type")
        if mtype == "input":
            raw_bytes = base64.b64decode(msg.get("b64") or "") if msg.get("b64") else str(msg.get("data") or "").encode("utf-8")
            if raw_bytes:
                os.write(master_fd, raw_bytes)
        elif mtype == "kill":
            os.kill(pid, signal.SIGTERM)
            break

    _wpid, status = os.waitpid(pid, 0)
    os.close(master_fd)
    code = os.waitstatus_to_exitcode(status)
    emit_event({"type": "exit", "code": code})
    return code


def main() -> int:
    cwd = sys.argv[1] if len(sys.argv) > 1 and os.path.isdir(sys.argv[1]) else os.getcwd()
    cols = max(20, min(300, int(sys.argv[2]))) if len(sys.argv) > 2 else 100
    rows = max(5, min(120, int(sys.argv[3]))) if len(sys.argv) > 3 else 28
    shell_cmd = (
        "powershell.exe -NoLogo"
        if sys.platform == "win32"
        else os.environ.get("SHELL", "/bin/bash")
    )
    try:
        if sys.platform == "win32":
            return run_windows_conpty(shell_cmd, cwd, cols, rows)
        return run_posix_pty(shell_cmd, cwd, cols, rows)
    except Exception as exc:
        emit_event({"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())
