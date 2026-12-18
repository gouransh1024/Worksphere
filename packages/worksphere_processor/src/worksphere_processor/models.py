from __future__ import annotations

from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field


class TaskActivityEvent(BaseModel):
    org_id: str
    task_id: str
    assignee_id: str | None = None
    status: Literal["todo", "in_progress", "in_review", "blocked", "done"]
    priority: Literal["low", "medium", "high", "urgent"] = "medium"
    cycle_time_hours: float | None = Field(default=None, ge=0.0)
    due_at: datetime | None = None
    occurred_at: datetime


class AssigneeMetrics(BaseModel):
    assignee_id: str
    total_events: int = 0
    completed_tasks: int = 0
    blocked_tasks: int = 0
    overdue_tasks: int = 0
    avg_cycle_time_hours: float = 0.0


class OrgProductivitySummary(BaseModel):
    org_id: str
    total_events: int = 0
    completed_count: int = 0
    blocked_count: int = 0
    overdue_count: int = 0
    completion_rate: float = 0.0
    avg_cycle_time_hours: float = 0.0
    assignees: list[AssigneeMetrics] = Field(default_factory=list)


class AiIngestionDocument(BaseModel):
    org_id: str
    source_type: Literal["task", "comment", "project", "milestone", "attachment_text", "runbook"]
    source_id: str
    title: str = Field(min_length=1, max_length=400)
    content: str = Field(min_length=1)
    allowed_roles: list[str] = Field(min_length=1)
    embedding_version: str = "mock-v1-384"


class IngestionCheckpoint(BaseModel):
    processed_ids: list[str] = Field(default_factory=list)
    failed_ids: list[str] = Field(default_factory=list)
    skipped_unchanged: int = 0
    indexed_chunks: int = 0
