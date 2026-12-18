from __future__ import annotations

import asyncio
import time
from typing import Any
import httpx
from prometheus_client import Counter, Histogram
from pydantic import BaseModel

from worksphere_ai.config import Settings
from worksphere_ai.security import redact_sensitive

PY_AI_REQUESTS = Counter(
    "worksphere_python_ai_requests_total",
    "Total Python AI requests",
    ["endpoint", "provider", "outcome"],
)
PY_AI_LATENCY = Histogram(
    "worksphere_python_ai_latency_seconds",
    "Python AI inference latency",
    ["endpoint", "provider"],
)


class LlmCompletionResult(BaseModel):
    text: str
    provider: str
    model: str
    prompt_tokens: int
    completion_tokens: int
    latency_ms: int
    used_fallback: bool = False


class AsyncLlmClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._semaphore = asyncio.Semaphore(settings.ai_max_concurrency)

    async def complete(
        self,
        *,
        endpoint: str,
        system_prompt: str,
        user_prompt: str,
        evidence_snippets: list[dict[str, Any]] | None = None,
    ) -> LlmCompletionResult:
        if not self.settings.ai_enabled:
            PY_AI_REQUESTS.labels(endpoint=endpoint, provider="disabled", outcome="degraded").inc()
            return LlmCompletionResult(
                text="AI features are currently disabled via AI_ENABLED=false.",
                provider="disabled",
                model="none",
                prompt_tokens=0,
                completion_tokens=0,
                latency_ms=0,
                used_fallback=True,
            )

        safe_user = redact_sensitive(user_prompt)
        start = time.perf_counter()

        async with self._semaphore:
            if self.settings.ai_provider == "mock":
                res = self._mock_complete(endpoint, system_prompt, safe_user, evidence_snippets)
                res.latency_ms = int((time.perf_counter() - start) * 1000)
                PY_AI_REQUESTS.labels(endpoint=endpoint, provider="mock", outcome="success").inc()
                PY_AI_LATENCY.labels(endpoint=endpoint, provider="mock").observe(
                    res.latency_ms / 1000.0
                )
                return res

            try:
                res = await self._openai_complete(system_prompt, safe_user)
                res.latency_ms = int((time.perf_counter() - start) * 1000)
                PY_AI_REQUESTS.labels(
                    endpoint=endpoint, provider=self.settings.ai_provider, outcome="success"
                ).inc()
                return res
            except Exception:
                # Safe deterministic fallback when upstream provider fails or times out
                fallback = self._mock_complete(endpoint, system_prompt, safe_user, evidence_snippets)
                fallback.used_fallback = True
                fallback.model = self.settings.ai_fallback_model
                fallback.latency_ms = int((time.perf_counter() - start) * 1000)
                PY_AI_REQUESTS.labels(
                    endpoint=endpoint, provider=self.settings.ai_provider, outcome="fallback"
                ).inc()
                return fallback

    async def _openai_complete(self, system_prompt: str, user_prompt: str) -> LlmCompletionResult:
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if self.settings.openai_api_key:
            headers["Authorization"] = f"Bearer {self.settings.openai_api_key}"
        url = f"{self.settings.openai_base_url.rstrip('/')}/chat/completions"

        async with httpx.AsyncClient(timeout=self.settings.ai_timeout_seconds) as client:
            resp = await client.post(
                url,
                headers=headers,
                json={
                    "model": self.settings.ai_chat_model,
                    "temperature": 0.1,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                },
            )
            resp.raise_for_status()
            data = resp.json()
            text = data["choices"][0]["message"]["content"]
            usage = data.get("usage", {})
            return LlmCompletionResult(
                text=text,
                provider=self.settings.ai_provider,
                model=self.settings.ai_chat_model,
                prompt_tokens=int(usage.get("prompt_tokens", max(1, len(user_prompt) // 4))),
                completion_tokens=int(usage.get("completion_tokens", max(1, len(text) // 4))),
                latency_ms=0,
            )

    def _mock_complete(
        self,
        endpoint: str,
        system_prompt: str,
        user_prompt: str,
        evidence_snippets: list[dict[str, Any]] | None,
    ) -> LlmCompletionResult:
        prompt_tokens = max(1, (len(system_prompt) + len(user_prompt)) // 4)
        if endpoint == "anomaly-explain":
            text = (
                f"Advisory anomaly explanation based on observed delivery metrics: {user_prompt[:240]}. "
                "Verify blocked tasks and overdue owners before reprioritizing."
            )
        elif endpoint == "triage":
            lower = user_prompt.lower()
            priority = "high" if any(k in lower for k in ("security", "outage", "urgent")) else "medium"
            text = f'{{"suggested_priority": "{priority}", "confidence": 0.76, "uncertainties": ["Advisory AI triage"]}}'
        else:
            snippets = evidence_snippets or []
            if not snippets:
                text = "Insufficient verified workspace evidence to answer reliably."
            else:
                cited = "; ".join(
                    f"{s.get('title', 'Record')} [source:{s.get('source_id', 'unknown')}]"
                    for s in snippets[:3]
                )
                text = f"Grounded summary from authorized records: {cited}"

        return LlmCompletionResult(
            text=text,
            provider="mock",
            model="worksphere-python-mock-v1",
            prompt_tokens=prompt_tokens,
            completion_tokens=max(1, len(text) // 4),
            latency_ms=0,
        )
