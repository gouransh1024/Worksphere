from __future__ import annotations

from typing import Any, Literal
from fastapi import Depends, FastAPI, HTTPException, Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel, Field

from worksphere_ai.agent_graph import BoundedWorkflowAgent
from worksphere_ai.analytics import (
    TaskSnapshot,
    compute_org_analytics,
    fetch_org_tasks_from_db,
)
from worksphere_ai.config import get_settings
from worksphere_ai.llm_client import AsyncLlmClient
from worksphere_ai.mcp_tools import MCP_TOOLS, execute_mcp_tool
from worksphere_ai.security import TenantRateLimiter, guard_prompt_input, verify_service_token

settings = get_settings()
llm_client = AsyncLlmClient(settings)
rate_limiter = TenantRateLimiter(settings.ai_rate_limit_per_min)
workflow_agent = BoundedWorkflowAgent(
    settings.database_url, max_steps=settings.agent_max_steps
)

app = FastAPI(
    title="WorkSphere Python Analytics, RAG & Agent Service",
    version="1.0.0",
    description="Independently deployable analytics, grounded Q&A, anomaly explanation, bounded agent, and MCP tool server.",
)


class QaRequest(BaseModel):
    org_id: str
    question: str = Field(min_length=1, max_length=4000)
    evidence_snippets: list[dict[str, Any]] = Field(default_factory=list)


class TriageRequest(BaseModel):
    org_id: str
    title: str = Field(min_length=1, max_length=400)
    description: str = ""


class AnomalyExplainRequest(BaseModel):
    org_id: str
    tasks: list[TaskSnapshot] = Field(default_factory=list)


class AgentRunRequest(BaseModel):
    org_id: str
    user_id: str
    user_role: str
    goal: str = Field(min_length=3, max_length=4000)
    thread_id: str | None = None
    snapshot_tasks: list[TaskSnapshot] | None = None


class AgentResumeRequest(BaseModel):
    org_id: str
    thread_id: str
    decision: Literal["approve", "reject"]
    approver_id: str


class McpCallRequest(BaseModel):
    org_id: str
    user_role: str
    tool_name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    snapshot_tasks: list[TaskSnapshot] | None = None


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "worksphere-python-ai"}


@app.get("/ready")
def ready() -> dict[str, Any]:
    return {
        "status": "ready",
        "ai_enabled": settings.ai_enabled,
        "provider": settings.ai_provider,
    }


@app.get("/metrics")
def metrics() -> Response:
    return Response(content=generate_latest(), media_type=CONTENT_TYPE_LATEST)


@app.get("/api/v1/analytics/org/{org_id}", dependencies=[Depends(verify_service_token)])
def org_analytics(org_id: str) -> dict[str, Any]:
    db_tasks = fetch_org_tasks_from_db(settings.database_url, org_id)
    if db_tasks is None:
        report = compute_org_analytics(org_id, [], data_source="degraded_empty")
    else:
        report = compute_org_analytics(org_id, db_tasks, data_source="postgresql")
    return report.model_dump(mode="json")


@app.post("/api/v1/ai/qa", dependencies=[Depends(verify_service_token)])
async def ai_qa(req: QaRequest) -> dict[str, Any]:
    rate_limiter.check(req.org_id)
    clean_question = guard_prompt_input(req.question)
    result = await llm_client.complete(
        endpoint="qa",
        system_prompt="Answer strictly from provided evidence snippets; never invent facts.",
        user_prompt=clean_question,
        evidence_snippets=req.evidence_snippets,
    )
    confidence = 0.85 if req.evidence_snippets and not result.used_fallback else 0.25
    return {
        "answer": result.text,
        "provider": result.provider,
        "model": result.model,
        "used_fallback": result.used_fallback,
        "confidence": confidence,
        "evidence_count": len(req.evidence_snippets),
        "advisory_notice": "AI output is advisory and grounded only in supplied evidence.",
        "usage": {
            "prompt_tokens": result.prompt_tokens,
            "completion_tokens": result.completion_tokens,
            "latency_ms": result.latency_ms,
        },
    }


@app.post("/api/v1/ai/triage", dependencies=[Depends(verify_service_token)])
async def ai_triage(req: TriageRequest) -> dict[str, Any]:
    rate_limiter.check(req.org_id)
    clean_title = guard_prompt_input(req.title)
    clean_desc = guard_prompt_input(req.description or req.title)
    result = await llm_client.complete(
        endpoint="triage",
        system_prompt="Classify task priority and uncertainties.",
        user_prompt=f"{clean_title}\n{clean_desc}",
    )
    return {"triage_raw": result.text, "model": result.model, "latency_ms": result.latency_ms}


@app.post("/api/v1/ai/anomaly-explain", dependencies=[Depends(verify_service_token)])
async def explain_anomalies(req: AnomalyExplainRequest) -> dict[str, Any]:
    rate_limiter.check(req.org_id)
    report = compute_org_analytics(req.org_id, req.tasks, data_source="request_snapshot")
    result = await llm_client.complete(
        endpoint="anomaly-explain",
        system_prompt="Explain detected project delivery anomalies conservatively.",
        user_prompt=f"Health={report.health_score}, Blocked={report.blocked_tasks}, Overdue={report.overdue_tasks}, Anomalies={report.anomalies}",
    )
    return {
        "analytics": report.model_dump(mode="json"),
        "explanation": result.text,
        "advisory_notice": "Verify anomalies directly against task statuses.",
    }


@app.post("/api/v1/agent/run", dependencies=[Depends(verify_service_token)])
def run_agent(req: AgentRunRequest) -> dict[str, Any]:
    rate_limiter.check(req.org_id)
    if not settings.ai_enabled:
        return {"status": "degraded", "message": "AI agent disabled via AI_ENABLED=false"}
    state = workflow_agent.run(
        org_id=req.org_id,
        user_id=req.user_id,
        user_role=req.user_role,
        goal=req.goal,
        thread_id=req.thread_id,
        fallback_tasks=req.snapshot_tasks,
    )
    return state.model_dump(mode="json")


@app.post("/api/v1/agent/resume", dependencies=[Depends(verify_service_token)])
def resume_agent(req: AgentResumeRequest) -> dict[str, Any]:
    state = workflow_agent.resume(
        thread_id=req.thread_id,
        org_id=req.org_id,
        decision=req.decision,
        approver_id=req.approver_id,
    )
    if not state:
        raise HTTPException(status_code=404, detail="Agent checkpoint thread not found")
    return state.model_dump(mode="json")


@app.get("/api/v1/mcp/tools", dependencies=[Depends(verify_service_token)])
def list_mcp_tools() -> dict[str, Any]:
    return {"tools": [tool.model_dump() for tool in MCP_TOOLS.values()]}


@app.post("/api/v1/mcp/call", dependencies=[Depends(verify_service_token)])
def call_mcp_tool(req: McpCallRequest) -> dict[str, Any]:
    return execute_mcp_tool(
        tool_name=req.tool_name,
        org_id=req.org_id,
        user_role=req.user_role,
        arguments=req.arguments,
        database_url=settings.database_url,
        fallback_tasks=req.snapshot_tasks,
    )
