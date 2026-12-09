"""Start Quizki and open it in your browser."""

import atexit
import os
import threading
import webbrowser

from quizki.server import app, engine

PORT = int(os.environ.get("QUIZKI_PORT", 5173))

if __name__ == "__main__":
    atexit.register(engine.close)
    if not os.environ.get("QUIZKI_NO_BROWSER"):
        threading.Timer(1.0, lambda: webbrowser.open(f"http://127.0.0.1:{PORT}")).start()
    print(f"Quizki running at http://127.0.0.1:{PORT}  (close this window to quit)")
    app.run(host="127.0.0.1", port=PORT, threaded=True)
