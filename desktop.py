"""Desktop entry point: runs AnkiLearn in its own app window (used for the .exe / .app builds)."""

import os
import socket
import sys
import threading
import webbrowser

from ankilearn.core import APP_DIR

INSTANCE_PORT = 51735  # held open while running so a second launch can tell


def already_running() -> bool:
    global _guard
    _guard = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        _guard.bind(("127.0.0.1", INSTANCE_PORT))
        _guard.listen(1)
        return False
    except OSError:
        return True


def alert(msg: str) -> None:
    if sys.platform == "win32":
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, msg, "AnkiLearn", 0x40)
    else:
        print(msg)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> None:
    APP_DIR.mkdir(parents=True, exist_ok=True)
    if getattr(sys, "frozen", False):
        # windowed builds have no console; keep a log for troubleshooting
        log = open(APP_DIR / "ankilearn.log", "w", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = log

    if already_running():
        alert("AnkiLearn is already open.")
        return

    from werkzeug.serving import make_server

    from ankilearn.server import app, engine

    port = free_port()
    server = make_server("127.0.0.1", port, app, threaded=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{port}/"
    print("AnkiLearn serving", url, "collection:", engine.path, flush=True)

    try:
        import webview

        webview.settings["ALLOW_DOWNLOADS"] = True
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
        webview.create_window("AnkiLearn", url, width=1280, height=880, min_size=(380, 560))
        webview.start(private_mode=False, storage_path=str(APP_DIR / "webview"))
    except Exception as e:  # no embedded browser available - fall back to the default browser
        print("App window unavailable, using browser:", e)
        webbrowser.open(url)
        threading.Event().wait()  # keep serving until the process is ended
    finally:
        server.shutdown()
        engine.close()


if __name__ == "__main__":
    main()
