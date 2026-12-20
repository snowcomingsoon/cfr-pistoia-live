#!/usr/bin/env python3
"""Local HTTP server for IdroPistoia Live with cached /api/cfr live proxy."""

from __future__ import annotations

import functools
import http.server
import json
import os
import socketserver
import sys
import threading
import time

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT_DIR, "scripts"))
from fetch_cfr import fetch_cfr_data  # noqa: E402

CACHE_TTL_SEC = 60
_cache_lock = threading.Lock()
_cache_bytes: bytes | None = None
_cache_ts: float = 0.0


def get_live_cfr_bytes() -> bytes:
    global _cache_bytes, _cache_ts
    now = time.time()
    with _cache_lock:
        if _cache_bytes is not None and (now - _cache_ts) < CACHE_TTL_SEC:
            return _cache_bytes
    payload = fetch_cfr_data(include_series=True)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with _cache_lock:
        _cache_bytes = raw
        _cache_ts = time.time()
    return raw


class CfrHandler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path == "/api/cfr":
            try:
                body = get_live_cfr_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cache-Control", "public, max-age=60")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except Exception as exc:
                err = json.dumps({"error": str(exc)}).encode("utf-8")
                self.send_response(502)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err)))
                self.end_headers()
                self.wfile.write(err)
            return
        super().do_GET()

    def log_message(self, format: str, *args: object) -> None:
        print(f"[server] {self.address_string()} - {format % args}")


def main() -> None:
    port = int(os.environ.get("PORT", sys.argv[1] if len(sys.argv) > 1 else "8080"))
    handler = functools.partial(CfrHandler, directory=ROOT_DIR)
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", port), handler) as httpd:
        print(f"IdroPistoia Live running at http://127.0.0.1:{port}/ (API: /api/cfr)")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
