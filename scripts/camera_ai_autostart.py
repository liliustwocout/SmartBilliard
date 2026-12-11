"""Install or remove the Windows Startup shortcut for the SmartBilliard Camera AI service."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SHORTCUT_NAME = "SmartBilliard Camera AI.lnk"


def shortcut_path() -> Path:
    appdata = os.environ.get("APPDATA")
    if not appdata:
        raise RuntimeError("Không tìm thấy biến môi trường APPDATA.")
    return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / SHORTCUT_NAME


def install() -> Path:
    target = ROOT / ".venv" / "Scripts" / "pythonw.exe"
    script = ROOT / "scripts" / "camera_ai_service.py"
    if not target.is_file():
        raise FileNotFoundError(f"Không tìm thấy {target}. Hãy cài môi trường .venv trước.")
    if not script.is_file():
        raise FileNotFoundError(f"Không tìm thấy {script}.")

    lnk = shortcut_path()
    lnk.parent.mkdir(parents=True, exist_ok=True)

    env = {
        **os.environ,
        "SB_LNK_PATH": str(lnk),
        "SB_LNK_TARGET": str(target),
        "SB_LNK_ARGS": f'"{script}"',
        "SB_LNK_WORKDIR": str(ROOT),
    }
    ps_command = (
        "$ws = New-Object -ComObject WScript.Shell; "
        "$sc = $ws.CreateShortcut($env:SB_LNK_PATH); "
        "$sc.TargetPath = $env:SB_LNK_TARGET; "
        "$sc.Arguments = $env:SB_LNK_ARGS; "
        "$sc.WorkingDirectory = $env:SB_LNK_WORKDIR; "
        "$sc.Save()"
    )
    subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_command],
        check=True,
        env=env,
    )
    return lnk


def remove() -> Path:
    lnk = shortcut_path()
    lnk.unlink(missing_ok=True)
    return lnk


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Cài hoặc gỡ tự khởi động cùng Windows cho dịch vụ Camera AI."
    )
    parser.add_argument("action", choices=["install", "remove"])
    args = parser.parse_args(argv)

    if args.action == "install":
        lnk = install()
        print(f"Đã cài tự khởi động Camera AI: {lnk}")
    else:
        lnk = remove()
        print(f"Đã gỡ tự khởi động Camera AI (nếu có): {lnk}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
