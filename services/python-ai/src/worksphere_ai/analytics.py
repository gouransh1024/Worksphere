from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
import psycopg
from pydantic import BaseModel, Field


class TaskSnapshot(BaseModel):
    id: str
    title: str
    status: str
    priority: str
    assignee_id: str | None = None
    due_date: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class WorkloadItem(BaseModel):
    assignee_id: str
    active_tasks: int
    blocked_tasks: int
    done_tasks: int


class OrgAnalyticsReport(BaseModel):
    org_id: str
    total_tasks: int
    completed_tasks: int
    blocked_tasks: int
    overdue_tasks: int
    completion_rate: float
    health_score: float
    avg_cycle_time_hours: float
    anomalies: list[str] = Field(default_factory=list)
    workload: list[WorkloadItem] = Field(default_factory=list)
    data_source: str = "postgresql"


def compute_org_analytics(
    org_id: str,
    tasks: list[TaskSnapshot],
    *,
    data_source: str = "snapshot",
) -> OrgAnalyticsReport:
    now = datetime.now(timezone.utc)
    total = len(tasks)
    completed = sum(1 for t in tasks if t.status == "done")
    blocked = sum(1 for t in tasks if t.status == "blocked")
    overdue = sum(
        1
        for t in tasks
        if t.due_date is not None and t.due_date.astimezone(timezone.utc) < now and t.status != "done"
    )

    cycle_hours: list[float] = []
    per_assignee: dict[str, dict[str, int]] = {}
    for task in tasks:
        if task.status == "done" and task.created_at and task.updated_at:
            delta_h = max(0.0, (task.updated_at - task.created_at).total_seconds() / 3600.0)
            cycle_hours.append(delta_h)
        key = task.assignee_id or "unassigned"
        bucket = per_assignee.setdefault(key, {"active": 0, "blocked": 0, "done": 0})
        if task.status == "done":
            bucket["done"] += 1
        elif task.status == "blocked":
            bucket["blocked"] += 1
            bucket["active"] += 1
        else:
            bucket["active"] += 1

    completion_rate = round(completed / total, 4) if total > 0 else 1.0
    blocked_ratio = (blocked / total) if total > 0 else 0.0
    overdue_ratio = (overdue / total) if total > 0 else 0.0
    health_score = round(max(0.0, min(100.0, 100.0 - blocked_ratio * 45.0 - overdue_ratio * 40.0)), 1)

    anomalies: list[str] = []
    if total >= 3 and blocked_ratio >= 0.3:
        anomalies.append("HIGH_BLOCKED_RATIO")
    if total >= 3 and overdue_ratio >= 0.25:
        anomalies.append("OVERDUE_SPIKE")
    for assignee_id, counts in per_assignee.items():
        if assignee_id != "unassigned" and counts["active"] >= 8:
            anomalies.append(f"WORKLOAD_IMBALANCE:{assignee_id}")

    workload = [
        WorkloadItem(
            assignee_id=assignee_id,
            active_tasks=counts["active"],
            blocked_tasks=counts["blocked"],
            done_tasks=counts["done"],
        )
        for assignee_id, counts in sorted(per_assignee.items())
    ]

    return OrgAnalyticsReport(
        org_id=org_id,
        total_tasks=total,
        completed_tasks=completed,
        blocked_tasks=blocked,
        overdue_tasks=overdue,
        completion_rate=completion_rate,
        health_score=health_score,
        avg_cycle_time_hours=round(sum(cycle_hours) / len(cycle_hours), 2) if cycle_hours else 0.0,
        anomalies=anomalies,
        workload=workload,
        data_source=data_source,
    )


def fetch_org_tasks_from_db(database_url: str, org_id: str) -> list[TaskSnapshot] | None:
    try:
        with psycopg.connect(database_url, connect_timeout=2) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id::text, title, status, priority, assignee_id::text,
                           due_date, created_at, updated_at
                    FROM tasks
                    WHERE org_id = %s::uuid AND deleted_at IS NULL
                    ORDER BY updated_at DESC
                    LIMIT 1000
                    """,
                    (org_id,),
                )
                rows: list[tuple[Any, ...]] = cur.fetchall()
                return [
                    TaskSnapshot(
                        id=r[0],
                        title=r[1],
                        status=r[2],
                        priority=r[3],
                        assignee_id=r[4],
                        due_date=r[5],
                        created_at=r[6],
                        updated_at=r[7],
                    )
                    for r in rows
                ]
    except Exception:
        return None
