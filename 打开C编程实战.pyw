"""Double-click entry for the local Windows C exercise."""
import ctypes
import json
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import ProxyHandler, build_opener
import webbrowser

ROOT = Path(__file__).resolve().parent
URL = "http://127.0.0.1:8765"


def ready():
    try:
        with build_opener(ProxyHandler({})).open(URL + "/api/config", timeout=1) as response:
            return json.load(response).get("student_runner") == "isolated-v1"
    except (OSError, ValueError, AttributeError):
        return False


def launch():
    if not ready():
        logs = ROOT / "output"
        logs.mkdir(exist_ok=True)
        with (logs / "student-launch.log").open("ab") as log:
            child = subprocess.Popen([sys.executable, "-X", "utf8", "-B", "work/launch.py"],
                                     cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                     creationflags=subprocess.CREATE_NO_WINDOW)
        for _ in range(60):
            time.sleep(0.25)
            if ready():
                break
            if child.poll() is not None:
                raise RuntimeError("请检查 Python 版本或关闭占用 8765 端口的旧版服务。详见 output/student-launch.log。")
        else:
            raise RuntimeError("服务启动较慢，请稍后再双击一次。")
    if not webbrowser.open(URL + "/lesson#student-design"):
        raise RuntimeError("请用浏览器打开 " + URL + "/lesson#student-design")


if __name__ == "__main__":
    try:
        launch()
    except Exception as error:
        ctypes.windll.user32.MessageBoxW(None, str(error), "VMObserve", 16)
