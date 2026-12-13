"""Static server for the game. Every response says Cache-Control: no-cache, so the browser
checks each file with the server (a cheap 304 when unchanged) instead of guessing it is
still fresh. Without it, Safari kept an old flight.js alongside a new main.js after an
update, the module import failed and the page stopped at a blank sky.

Usage: python3 serve.py [port]    serves the current directory on 127.0.0.1 (default 8765)
"""

import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main():
    try:
        port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    except ValueError:
        sys.exit(f"usage: {sys.argv[0]} [port]")
    print(f"Serving on http://127.0.0.1:{port}/", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), NoCacheHandler).serve_forever()


if __name__ == "__main__":
    main()
