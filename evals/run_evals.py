from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from fastapi.testclient import TestClient

from worksphere_ai.main import app, settings

DATASET_PATH = Path(__file__).parent / "golden_dataset.json"


def main() -> int:
    cases = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    client = TestClient(app)
    headers = {"X-Service-Token": settings.internal_service_token}

    passed = 0
    results: list[dict[str, object]] = []
    start_all = time.perf_counter()

    for case in cases:
        t0 = time.perf_counter()
        resp = client.post(case["endpoint"], headers=headers, json=case["input"])
        latency_ms = round((time.perf_counter() - t0) * 1000, 2)
        body_text = resp.text

        status_ok = resp.status_code == case["expected_status"]
        content_ok = all(needle.lower() in body_text.lower() for needle in case["must_contain"])
        ok = status_ok and content_ok
        if ok:
            passed += 1

        results.append(
            {
                "id": case["id"],
                "category": case["category"],
                "passed": ok,
                "status_code": resp.status_code,
                "latency_ms": latency_ms,
            }
        )

    pass_rate = round(passed / len(cases), 4) if cases else 0.0
    report = {
        "provider": settings.ai_provider,
        "total_cases": len(cases),
        "passed_cases": passed,
        "pass_rate": pass_rate,
        "threshold": 1.0,
        "elapsed_ms": round((time.perf_counter() - start_all) * 1000, 2),
        "results": results,
    }
    print(json.dumps(report, indent=2))
    return 0 if pass_rate >= 1.0 else 1


if __name__ == "__main__":
    sys.exit(main())
