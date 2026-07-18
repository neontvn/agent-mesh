"""Minimal stdlib-only HTTP server shared by the demo agents."""

from __future__ import annotations

import json
import os
import random
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable


def think(min_s: float = 0.3, max_s: float = 0.9) -> None:
    """Pause briefly so work and routing are visible in the dashboard."""
    time.sleep(random.uniform(min_s, max_s))


def agent_id() -> str:
    return os.environ.get("AGENT_ID", "unknown-agent")


def run_agent(handle: Callable[[str, dict], dict], port: int) -> None:
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802 (stdlib naming)
            length = int(self.headers.get("Content-Length", 0))
            raw = self.rfile.read(length) if length else b""
            try:
                payload = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                payload = {"_raw": raw.decode("utf-8", "replace")}
            capability = self.headers.get("X-AgentMesh-Capability", "")

            try:
                result = handle(capability, payload)
                body = json.dumps(result).encode("utf-8")
                status = 200
            except Exception as exc:  # noqa: BLE001 (surface failures to mesh)
                body = json.dumps({"error": str(exc)}).encode("utf-8")
                status = 500

            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    print(f"{agent_id()} listening on 127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()

