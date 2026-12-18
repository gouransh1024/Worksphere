# WorkSphere — Multi-Tenant B2B SaaS & Agentic Workflow Platform

WorkSphere is a production-structured, multi-tenant B2B project management, workflow automation, delivery analytics, and governed AI assistant platform built with **Next.js (App Router)**, **Node.js / Express / TypeScript**, **Python FastAPI**, and **PostgreSQL 16 + `pgvector`**.

## Live Frontend
- **Vercel Production:** https://worksphere-web-eight.vercel.app

## Architecture & Repository Layout

```text
worksphere/
├── apps/web/                     # Next.js 15 App Router frontend (Vercel)
├── services/api/                 # Express REST API, Auth/RBAC, LLM Gateway, BullMQ workers
├── services/python-ai/           # FastAPI analytics, RAG Q&A, bounded agent & MCP tools
├── packages/worksphere_processor/# Memory-safe streaming Python processor & AI ingestion pipeline
├── prompts/                      # Versioned prompt templates, agent graph & MCP tool JSON schemas
├── evals/                        # Golden dataset & deterministic AI safety/quality eval harness
├── infra/                        # Multi-stage Dockerfiles, Compose, Caddy TLS, backups, Prometheus alerts
├── .github/                      # CI/CD workflows, AI quality gates, CODEOWNERS & PR templates
├── render.yaml                   # Render Blueprint (API, Python AI, Worker, PostgreSQL 16, Redis)
└── scripts/run-local.mjs         # One-command local full-stack runner (with embedded PGlite)
```

## Core Capabilities
- **Multi-Tenant Isolation & RBAC:** Row-level `org_id` scoping, PostgreSQL composite foreign keys, immutable `audit_logs` and `activity_timeline` triggers, and 5 roles (`platform_admin`, `org_owner`, `project_manager`, `team_member`, `auditor` read-only).
- **Auth Security:** Short-lived JWT access tokens + rotating HTTP-only refresh tokens stored SHA-256 hashed in DB with token-family reuse detection.
- **Optimistic Concurrency Control (`409 Conflict`):** Atomic `version` checks inside PostgreSQL transactions on `PATCH /api/v1/tasks/:id`, returning latest server state on conflict and deduplicating notifications via deterministic `idempotency_key`s.
- **Governed AI & Vector Retrieval:** `pgvector` similarity search filtered by `org_id`, `allowed_roles`, `deleted_at`, and `retention_until`, PII/secret redaction, prompt-injection defense, bounded stateful agent with human-in-the-loop (HITL) approval + compensation rollback, and deterministic offline `AI_PROVIDER=mock` mode.

## Local Development

```bash
# 1. Install Node & Python dependencies
npm install
uv venv --python 3.13 .venv
uv pip install --python .venv/Scripts/python.exe -e "packages/worksphere_processor[dev]" -e "services/python-ai[dev]"

# 2. Build frontend and run full stack locally (starts embedded PostgreSQL 16 + pgvector, API, Python AI, Web)
npm run build:web
npm run dev
```

Open **http://localhost:3000** and sign in with the seeded demo account:
- **Email:** `owner@acme.example` (or `pm@acme.example`, `member@acme.example`, `auditor@acme.example`)
- **Password:** `WorkSphereSeed!2026`

## Verification Commands

```bash
npm run typecheck
npm test                  # Node API unit tests
npm run test:integration  # PostgreSQL 16 + pgvector + Supertest E2E tests
npm run test:web          # React Testing Library component tests
.venv\Scripts\python.exe -m pytest packages\worksphere_processor\tests services\python-ai\tests -v
.venv\Scripts\python.exe evals\run_evals.py
```

## Cloud Deployment (Render Backend + Vercel Frontend)
1. **Backend (Render Blueprint):** Deploy [render.yaml](render.yaml) on Render (`worksphere-db`, `worksphere-redis`, `worksphere-python-ai`, `worksphere-api`, `worksphere-worker`). Set `INTERNAL_SERVICE_TOKEN` and `CORS_ORIGIN=https://worksphere-web-eight.vercel.app`.
2. **Frontend (Vercel):** Set `NEXT_PUBLIC_API_URL` on `worksphere-web` to your Render API URL (`https://<worksphere-api>.onrender.com`) and redeploy production.
