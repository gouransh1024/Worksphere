from __future__ import annotations

from typing import Any, Literal
from fastapi import HTTPException
from pydantic import BaseModel, Field

from worksphere_ai.analytics import TaskSnapshot, fetch_org_tasks_from_db


class McpToolDefinition(BaseModel):
    name: str
    mode: Literal["read", "write"]
    requires_approval: bool
    allowed_roles: list[str]
    description: str
    input_schema: dict[str, Any]


class SearchProjectTasksArgs(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    status: Literal["todo", "in_progress", "in_review", "blocked", "done"] | None = None
    limit: int = Field(default=5, ge=1, le=20)


class ProposeTaskReassignmentArgs(BaseModel):
    task_id: str
    proposed_assignee_id: str | None = None
    proposed_status: Literal["todo", "in_progress", "in_review", "blocked", "done"] | None = None
    reason: str = Field(min_length=3, max_length=1000)
    idempotency_key: str = Field(min_length=6, max_length=255)


MCP_TOOLS: dict[str, McpToolDefinition] = {
    "search_project_tasks": McpToolDefinition(
        name="search_project_tasks",
        mode="read",
        requires_approval=False,
        allowed_roles=["platform_admin", "org_owner", "project_manager", "team_member", "auditor"],
        description="Read-only search across tasks scoped strictly to caller org_id.",
        input_schema=SearchProjectTasksArgs.model_json_schema(),
    ),
    "propose_task_reassignment": McpToolDefinition(
        name="propose_task_reassignment",
        mode="write",
        requires_approval=True,
        allowed_roles=["platform_admin", "org_owner", "project_manager"],
        description="Write tool creating a pending HITL proposal with idempotency key and compensation support.",
        input_schema=ProposeTaskReassignmentArgs.model_json_schema(),
    ),
}


def execute_mcp_tool(
    *,
    tool_name: str,
    org_id: str,
    user_role: str,
    arguments: dict[str, Any],
    database_url: str,
    fallback_tasks: list[TaskSnapshot] | None = None,
) -> dict[str, Any]:
    tool = MCP_TOOLS.get(tool_name)
    if not tool:
        raise HTTPException(
            status_code=403,
            detail=f"Tool '{tool_name}' is blocked; arbitrary URL, SQL, or shell tools are prohibited.",
        )

    if user_role not in tool.allowed_roles:
        raise HTTPException(
            status_code=403,
            detail=f"Role '{user_role}' is not authorized to invoke tool '{tool_name}'",
        )

    if tool_name == "search_project_tasks":
        parsed = SearchProjectTasksArgs.model_validate(arguments)
        tasks = fetch_org_tasks_from_db(database_url, org_id)
        if tasks is None:
            tasks = fallback_tasks or []
        q_lower = parsed.query.lower()
        matches = [
            t.model_dump(mode="json")
            for t in tasks
            if (parsed.status is None or t.status == parsed.status)
            and (q_lower in t.title.lower() or parsed.query == "*")
        ][: parsed.limit]
        return {"tool": tool_name, "mode": "read", "count": len(matches), "tasks": matches}

    parsed_write = ProposeTaskReassignmentArgs.model_validate(arguments)
    return {
        "tool": tool_name,
        "mode": "write",
        "requires_approval": True,
        "status": "awaiting_human_approval",
        "proposal": {
            "org_id": org_id,
            "task_id": parsed_write.task_id,
            "proposed_assignee_id": parsed_write.proposed_assignee_id,
            "proposed_status": parsed_write.proposed_status,
            "reason": parsed_write.reason,
            "idempotency_key": parsed_write.idempotency_key,
        },
    }
