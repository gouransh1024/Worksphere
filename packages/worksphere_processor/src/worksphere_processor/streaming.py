from __future__ import annotations

import csv
import json
import time
import tracemalloc
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator
from pydantic import ValidationError

from worksphere_processor.models import (
    AssigneeMetrics,
    OrgProductivitySummary,
    TaskActivityEvent,
)


def stream_jsonl_events(
    file_path: Path,
    *,
    skip_invalid: bool = True,
) -> Iterator[TaskActivityEvent]:
    """Yields validated TaskActivityEvent records line-by-line without loading the file into RAM."""
    with file_path.open("r", encoding="utf-8") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                yield TaskActivityEvent.model_validate_json(stripped)
            except (ValidationError, ValueError):
                if not skip_invalid:
                    raise


def stream_csv_events(
    file_path: Path,
    *,
    skip_invalid: bool = True,
) -> Iterator[TaskActivityEvent]:
    """Yields validated TaskActivityEvent records row-by-row from large CSV exports."""
    with file_path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            try:
                cleaned = {
                    "org_id": row["org_id"],
                    "task_id": row["task_id"],
                    "assignee_id": row.get("assignee_id") or None,
                    "status": row["status"],
                    "priority": row.get("priority") or "medium",
                    "cycle_time_hours": (
                        float(row["cycle_time_hours"]) if row.get("cycle_time_hours") else None
                    ),
                    "due_at": row.get("due_at") or None,
                    "occurred_at": row["occurred_at"],
                }
                yield TaskActivityEvent.model_validate(cleaned)
            except (ValidationError, ValueError, KeyError):
                if not skip_invalid:
                    raise


def compute_streaming_metrics(
    events: Iterator[TaskActivityEvent],
    *,
    reference_now: datetime | None = None,
) -> dict[str, OrgProductivitySummary]:
    """Aggregates multi-tenant productivity and overdue metrics in a single streaming pass."""
    now = reference_now or datetime.now(timezone.utc)
    org_totals: dict[str, dict[str, float]] = defaultdict(
        lambda: {
            "total": 0,
            "completed": 0,
            "blocked": 0,
            "overdue": 0,
            "cycle_sum": 0.0,
            "cycle_count": 0,
        }
    )
    assignee_totals: dict[str, dict[str, dict[str, float]]] = defaultdict(
        lambda: defaultdict(
            lambda: {
                "total": 0,
                "completed": 0,
                "blocked": 0,
                "overdue": 0,
                "cycle_sum": 0.0,
                "cycle_count": 0,
            }
        )
    )

    for event in events:
        o = org_totals[event.org_id]
        o["total"] += 1
        is_completed = event.status == "done"
        is_blocked = event.status == "blocked"
        is_overdue = (
            event.due_at is not None
            and event.due_at.astimezone(timezone.utc) < now
            and not is_completed
        )

        if is_completed:
            o["completed"] += 1
        if is_blocked:
            o["blocked"] += 1
        if is_overdue:
            o["overdue"] += 1
        if event.cycle_time_hours is not None:
            o["cycle_sum"] += event.cycle_time_hours
            o["cycle_count"] += 1

        if event.assignee_id:
            a = assignee_totals[event.org_id][event.assignee_id]
            a["total"] += 1
            if is_completed:
                a["completed"] += 1
            if is_blocked:
                a["blocked"] += 1
            if is_overdue:
                a["overdue"] += 1
            if event.cycle_time_hours is not None:
                a["cycle_sum"] += event.cycle_time_hours
                a["cycle_count"] += 1

    summaries: dict[str, OrgProductivitySummary] = {}
    for org_id, stats in org_totals.items():
        total = int(stats["total"])
        completed = int(stats["completed"])
        assignees = [
            AssigneeMetrics(
                assignee_id=assignee_id,
                total_events=int(a["total"]),
                completed_tasks=int(a["completed"]),
                blocked_tasks=int(a["blocked"]),
                overdue_tasks=int(a["overdue"]),
                avg_cycle_time_hours=(
                    round(a["cycle_sum"] / a["cycle_count"], 2) if a["cycle_count"] > 0 else 0.0
                ),
            )
            for assignee_id, a in sorted(assignee_totals[org_id].items())
        ]
        summaries[org_id] = OrgProductivitySummary(
            org_id=org_id,
            total_events=total,
            completed_count=completed,
            blocked_count=int(stats["blocked"]),
            overdue_count=int(stats["overdue"]),
            completion_rate=round(completed / total, 4) if total > 0 else 0.0,
            avg_cycle_time_hours=(
                round(stats["cycle_sum"] / stats["cycle_count"], 2)
                if stats["cycle_count"] > 0
                else 0.0
            ),
            assignees=assignees,
        )

    return summaries


def write_json_report(summaries: dict[str, OrgProductivitySummary], output_path: Path) -> None:
    payload = {org_id: summary.model_dump() for org_id, summary in summaries.items()}
    output_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def write_csv_report(summaries: dict[str, OrgProductivitySummary], output_path: Path) -> None:
    fieldnames = [
        "org_id",
        "total_events",
        "completed_count",
        "blocked_count",
        "overdue_count",
        "completion_rate",
        "avg_cycle_time_hours",
    ]
    with output_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for summary in summaries.values():
            writer.writerow(
                {
                    "org_id": summary.org_id,
                    "total_events": summary.total_events,
                    "completed_count": summary.completed_count,
                    "blocked_count": summary.blocked_count,
                    "overdue_count": summary.overdue_count,
                    "completion_rate": summary.completion_rate,
                    "avg_cycle_time_hours": summary.avg_cycle_time_hours,
                }
            )


def benchmark_streaming_memory(num_records: int = 25_000) -> dict[str, float]:
    """Benchmarks streaming aggregation peak RAM and throughput without file allocation."""
    def _synthetic_stream() -> Iterator[TaskActivityEvent]:
        now = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)
        statuses = ("todo", "in_progress", "in_review", "blocked", "done")
        for i in range(num_records):
            yield TaskActivityEvent(
                org_id=f"org-{i % 4}",
                task_id=f"task-{i}",
                assignee_id=f"user-{i % 20}",
                status=statuses[i % 5],
                priority="medium",
                cycle_time_hours=float((i % 24) + 1) if i % 5 == 4 else None,
                due_at=now,
                occurred_at=now,
            )

    tracemalloc.start()
    start = time.perf_counter()
    summaries = compute_streaming_metrics(_synthetic_stream())
    elapsed_sec = time.perf_counter() - start
    _, peak_bytes = tracemalloc.get_traced_memory()
    tracemalloc.stop()

    return {
        "records_processed": float(num_records),
        "orgs_aggregated": float(len(summaries)),
        "elapsed_seconds": round(elapsed_sec, 4),
        "records_per_second": round(num_records / max(elapsed_sec, 1e-6), 1),
        "peak_memory_mb": round(peak_bytes / (1024 * 1024), 4),
    }
