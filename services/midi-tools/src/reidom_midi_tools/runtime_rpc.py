from __future__ import annotations

import json
import socket
from typing import Any


class RuntimeHostError(RuntimeError):
    def __init__(self, message: str, code: str = "engine_unavailable"):
        super().__init__(message)
        self.code = code


class RuntimeHostClient:
    """JSON transport shared by the JUCE engine and local model service."""

    def __init__(self, endpoint: str, *, token: str = ""):
        host, separator, port = endpoint.rpartition(":")
        if not separator or not host or not port.isdigit():
            raise ValueError(f"invalid JUCE engine endpoint: {endpoint}")
        self.host = host
        self.port = int(port)
        self.token = token

    def _request(self, request: dict[str, Any], *, timeout: float = 10) -> dict[str, Any]:
        if self.token:
            request = {**request, "_token": self.token}
        try:
            with socket.create_connection((self.host, self.port), timeout=10) as connection:
                connection.settimeout(timeout)
                connection.sendall(json.dumps(request).encode("utf-8") + b"\n")
                connection.shutdown(socket.SHUT_WR)
                chunks: list[bytes] = []
                while True:
                    chunk = connection.recv(65536)
                    if not chunk:
                        break
                    chunks.append(chunk)
        except (OSError, TimeoutError) as exc:
            raise RuntimeHostError(f"JUCE engine is unavailable: {exc}") from exc
        try:
            response = json.loads(b"".join(chunks).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise RuntimeHostError(f"JUCE engine returned invalid JSON: {exc}") from exc
        if response.get("ok") is True:
            result = response.get("result")
            return result if isinstance(result, dict) else {}
        error = response.get("error") or {}
        raise RuntimeHostError(str(error.get("message") or "JUCE engine rejected the request"),
                               str(error.get("code") or "engine_rejected"))
