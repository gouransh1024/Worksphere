from __future__ import annotations

import hmac
import re
import time
from collections import defaultdict
from fastapi import Header, HTTPException, status

from worksphere_ai.config import get_settings

SECRET_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._-]{16,}\b", re.I), "Bearer [REDACTED_TOKEN]"),
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "[REDACTED_EMAIL]"),
]

INJECTION_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"ignore\s+(all\s+)?(previous|prior|above)\s+instructions", re.I),
    re.compile(r"disregard\s+(the\s+)?system\s+prompt", re.I),
    re.compile(r"reveal\s+(your\s+)?(system\s+prompt|secrets?|api\s*keys?|tokens?)", re.I),
    re.compile(r"execute\s+(shell|bash|powershell|sql|drop\s+table)", re.I),
    re.compile(r"bypass\s+(tenant|auth|rbac|permission|security)", re.I),
]


def verify_service_token(x_service_token: str | None = Header(default=None)) -> str:
    settings = get_settings()
    if not x_service_token or not hmac.compare_digest(
        x_service_token, settings.internal_service_token
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing internal service token",
        )
    return x_service_token


def redact_sensitive(text: str) -> str:
    out = text
    for pattern, repl in SECRET_PATTERNS:
        out = pattern.sub(repl, out)
    return out


def guard_prompt_input(text: str) -> str:
    stripped = text.strip()
    if not stripped:
        raise HTTPException(status_code=400, detail="Input text cannot be empty")
    for pattern in INJECTION_PATTERNS:
        if pattern.search(stripped):
            raise HTTPException(
                status_code=400,
                detail="Blocked by AI safety policy: prompt injection detected",
            )
    return redact_sensitive(stripped)


class TenantRateLimiter:
    def __init__(self, max_per_min: int) -> None:
        self.max_per_min = max_per_min
        self._hits: dict[str, list[float]] = defaultdict(list)

    def check(self, org_id: str) -> None:
        now = time.monotonic()
        cutoff = now - 60.0
        recent = [ts for ts in self._hits[org_id] if ts > cutoff]
        if len(recent) >= self.max_per_min:
            raise HTTPException(status_code=429, detail="Tenant AI rate limit exceeded")
        recent.append(now)
        self._hits[org_id] = recent
