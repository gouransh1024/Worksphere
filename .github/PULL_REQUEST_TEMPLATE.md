## Summary
Describe the architectural or product change and link the corresponding issue.

## Engineering & Security Checklist
- [ ] Strict layering maintained (`routes -> controllers -> services -> repositories -> schemas`)
- [ ] Server-side tenant isolation (`org_id`) and RBAC enforced; `auditor` remains strictly read-only
- [ ] Zero secrets or raw sensitive payloads logged
- [ ] Automated tests added (happy path, invalid input, auth/tenant boundary, failure path)

## AI & Prompt Change Checklist (if touching `/prompts`, `/evals`, or AI code)
- [ ] Prompt/schema version incremented and changelog updated in `prompts/registry.json`
- [ ] Ran deterministic local eval suite (`python evals/run_evals.py`) and verified thresholds pass
- [ ] Before/after eval metrics documented in PR description
- [ ] Rollback version verified (`rollbackVersion` in `prompts/registry.json`)
