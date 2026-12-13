#!/usr/bin/env python3
"""Local server for Turbo Tracker: python3 serve.py [port]

Like `python3 -m http.server`, but tells the browser to check for changed files on every load.
Without that, Chrome can keep running an old cached script against a new page after an update,
which breaks the app (buttons that do nothing).
"""
import functools
import http.server
import os
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # reuse a file only after checking it hasn't changed
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
here = os.path.dirname(os.path.abspath(__file__))
handler = functools.partial(NoCacheHandler, directory=here)
print(f"Turbo Tracker: http://localhost:{port}  (Ctrl+C to stop)")
http.server.ThreadingHTTPServer(("", port), handler).serve_forever()
