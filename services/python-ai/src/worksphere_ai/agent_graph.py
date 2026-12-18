from __future__ import annotations

import json
from typing import Any, Literal
from uuid import uuid4
import psycopg
from pydantic import BaseModel, Field

from worksphere_ai.analytics import TaskSnapshot
from worksphere_ai.mcp_tools import execute_mcp_tool
from worksphere_ai.security import guard_prompt_input


class AgentState(BaseModel):
    thread_id: str
    org_id: str
    user_id: str
    user_role: str
    goal: str
    step_count: int = 0
    max_steps: int = 5
    status: Literal["running", "awaiting_approval", "completed", "failed", "escalated"] = "running"
    trace: list[str] = Field(default_factory=list)
    retrieved_tasks: list[dict[str, Any]] = Field(default_factory=list)
    pending_proposal: dict[str, Any] | None = None
    final_answer: str | None = None


class CheckpointStore:
    def __init__(self, database_url: str) -> None:
        self.database_url = database_url
        self._memory: dict[str, AgentState] = {}

    def save(self, state: AgentState) -> None:
        self._memory[state.thread_id] = state
        try:
            with psycopg.connect(self.database_url, connect_timeout=2) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO agent_checkpoints (
                          thread_id, checkpoint_ns, org_id, user_id, state_json, step_count, status
                        )
                        VALUES (%s, 'default', %s::uuid, %s::uuid, %s::jsonb, %s, %s)
                        ON CONFLICT (thread_id, checkpoint_ns)
                        DO UPDATE SET
                          state_json = EXCLUDED.state_json,
                          step_count = EXCLUDED.step_count,
                          status = EXCLUDED.status,
                          updated_at = NOW()
                        """,
                        (
                            state.thread_id,
                            state.org_id,
                            state.user_id,
                            state.model_dump_json(),
                            state.step_count,
                            state.status,
                        ),
                    )
                    conn.commit()
        except Exception:
            # Memory fallback preserves functionality when DB is unavailable in isolated tests
            pass

    def load(self, thread_id: str, org_id: str) -> AgentState | None:
        mem = self._memory.get(thread_id)
        if mem and mem.org_id == org_id:
            return mem
        try:
            with psycopg.connect(self.database_url, connect_timeout=2) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT state_json::text
                        FROM agent_checkpoints
                        WHERE thread_id = %s AND org_id = %s::uuid AND checkpoint_ns = 'default'
                        """,
                        (thread_id, org_id),
                    )
                    row = cur.fetchone()
                    if row:
                        return AgentState.model_validate_json(row[0])
        except Exception:
            pass
        return None


class BoundedWorkflowAgent:
    """Bounded typed state-machine agent with checkpoint persistence and HITL interrupt/resume."""

    def __init__(self, database_url: str, *, max_steps: int = 5) -> None:
        self.database_url = database_url
        self.max_steps = max_steps
        self.checkpoints = CheckpointStore(database_url)

    def run(
        self,
        *,
        org_id: str,
        user_id: str,
        user_role: str,
        goal: str,
        thread_id: str | None = None,
        fallback_tasks: list[TaskSnapshot] | None = None,
    ) -> AgentState:
        safe_goal = guard_prompt_input(goal)
        state = AgentState(
            thread_id=thread_id or f"thread-{uuid4()}",
            org_id=org_id,
            user_id=user_id,
            user_role=user_role,
            goal=safe_goal,
            max_steps=self.max_steps,
        )

        # Step 1: Plan
        state.step_count += 1
        state.trace.append("plan: analyze user goal and select allowed tools")
        self.checkpoints.save(state)
        if state.step_count >= state.max_steps:
            return self._escalate(state, "Iteration budget exhausted at plan stage")

        # Step 2: Retrieve authorized tasks via read-only MCP tool
        state.step_count += 1
        search_res = execute_mcp_tool(
            tool_name="search_project_tasks",
            org_id=org_id,
            user_role=user_role,
            arguments={"query": "*", "limit": 5},
            database_url=self.database_url,
            fallback_tasks=fallback_tasks,
        )
        state.retrieved_tasks = search_res["tasks"]
        state.trace.append(f"retrieve: found {len(state.retrieved_tasks)} authorized tasks")
        self.checkpoints.save(state)

        # Step 3: Conditional edge — write proposal vs read-only answer
        state.step_count += 1
        requires_mutation = any(
            kw in safe_goal.lower() for kw in ("reassign", "mark", "move", "update", "close")
        )
        if requires_mutation and state.retrieved_tasks:
            if user_role == "auditor":
                state.status = "escalated"
                state.final_answer = (
                    "Escalated: auditor role is read-only and cannot initiate task mutations."
                )
                state.trace.append("escalate: auditor write attempt blocked")
                self.checkpoints.save(state)
                return state

            target_task = state.retrieved_tasks[0]
            proposal_res = execute_mcp_tool(
                tool_name="propose_task_reassignment",
                org_id=org_id,
                user_role=user_role,
                arguments={
                    "task_id": target_task["id"],
                    "proposed_status": "in_review",
                    "reason": f"Agent proposal for goal: {safe_goal[:120]}",
                    "idempotency_key": f"agent:{state.thread_id}:{target_task['id']}",
                },
                database_url=self.database_url,
            )
            state.pending_proposal = proposal_res["proposal"]
            state.status = "awaiting_approval"
            state.trace.append("hitl_interrupt: awaiting human confirmation before task mutation")
            state.final_answer = json.dumps(
                {
                    "actionRequired": "HUMAN_APPROVAL",
                    "targetTaskId": target_task["id"],
                    "proposedStatus": "in_review",
                }
            )
            self.checkpoints.save(state)
            return state

        state.status = "completed"
        state.trace.append("respond: read-only summary generated")
        if state.retrieved_tasks:
            titles = ", ".join(t["title"] for t in state.retrieved_tasks[:3])
            state.final_answer = f"Found {len(state.retrieved_tasks)} authorized tasks: {titles}."
        else:
            state.final_answer = "No matching tasks found in your organisation."
        self.checkpoints.save(state)
        return state

    def resume(
        self,
        *,
        thread_id: str,
        org_id: str,
        decision: Literal["approve", "reject"],
        approver_id: str,
    ) -> AgentState | None:
        state = self.checkpoints.load(thread_id, org_id)
        if not state or state.status != "awaiting_approval":
            return state

        state.step_count += 1
        if state.step_count > state.max_steps:
            return self._escalate(state, "Iteration budget exhausted on resume")

        if decision == "approve":
            state.status = "completed"
            state.trace.append(f"resume: approved by user {approver_id}")
            state.final_answer = "Human approval recorded; ready for transactional execution."
        else:
            state.status = "completed"
            state.trace.append(f"resume: rejected by user {approver_id}")
            state.final_answer = "Proposal rejected by human reviewer; no workspace changes applied."

        self.checkpoints.save(state)
        return state

    def _escalate(self, state: AgentState, reason: str) -> AgentState:
        state.status = "escalated"
        state.trace.append(f"escalate: {reason}")
        state.final_answer = reason
        self.checkpoints.save(state)
        return state
