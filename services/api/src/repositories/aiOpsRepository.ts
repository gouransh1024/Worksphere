import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

export class AiOpsRepository {
  constructor(private readonly pool: Pool) {}

  public async recordFeedback(params: {
    orgId: string;
    userId: string;
    conversationId: string;
    messageId: string;
    rating: 'up' | 'down';
    correctionText?: string;
  }) {
    const res = await this.pool.query(
      `INSERT INTO ai_feedback (org_id, user_id, conversation_id, message_id, rating, correction_text)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, org_id, user_id, conversation_id, message_id, rating, correction_text, created_at`,
      [
        params.orgId,
        params.userId,
        params.conversationId,
        params.messageId,
        params.rating,
        params.correctionText ?? null,
      ],
    );
    return res.rows[0]!;
  }

  public async createActionProposal(params: {
    orgId: string;
    requestedByUserId: string;
    agentThreadId: string;
    actionType: string;
    targetResourceType: string;
    targetResourceId: string;
    payloadJson: Record<string, unknown>;
    previousStateJson?: Record<string, unknown> | null;
    idempotencyKey: string;
  }) {
    const res = await this.pool.query(
      `INSERT INTO ai_action_proposals (
         org_id, requested_by_user_id, agent_thread_id, action_type,
         target_resource_type, target_resource_id, payload_json, previous_state_json, idempotency_key
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)
       ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
       RETURNING *`,
      [
        params.orgId,
        params.requestedByUserId,
        params.agentThreadId,
        params.actionType,
        params.targetResourceType,
        params.targetResourceId,
        JSON.stringify(params.payloadJson),
        params.previousStateJson ? JSON.stringify(params.previousStateJson) : null,
        params.idempotencyKey,
      ],
    );
    return res.rows[0]!;
  }

  public async listActionProposals(orgId: string, status?: string) {
    const values: unknown[] = [orgId];
    const clause = status ? 'AND status = $2' : '';
    if (status) values.push(status);

    const res = await this.pool.query(
      `SELECT * FROM ai_action_proposals WHERE org_id = $1 ${clause} ORDER BY created_at DESC LIMIT 50`,
      values,
    );
    return res.rows;
  }

  public async getActionProposal(orgId: string, proposalId: string) {
    const res = await this.pool.query(
      `SELECT * FROM ai_action_proposals WHERE id = $1 AND org_id = $2`,
      [proposalId, orgId],
    );
    return res.rows[0] ?? null;
  }

  public async updateProposalStatus(params: {
    orgId: string;
    proposalId: string;
    status: 'approved' | 'rejected' | 'executed' | 'compensated';
    approvedByUserId?: string;
    previousStateJson?: Record<string, unknown>;
  }) {
    const res = await this.pool.query(
      `UPDATE ai_action_proposals
       SET status = $3::varchar,
           approved_by_user_id = COALESCE($4::uuid, approved_by_user_id),
           approved_at = CASE WHEN $3::text IN ('approved', 'executed') AND approved_at IS NULL THEN NOW() ELSE approved_at END,
           executed_at = CASE WHEN $3::text = 'executed' THEN NOW() ELSE executed_at END,
           previous_state_json = COALESCE($5::jsonb, previous_state_json)
       WHERE id = $1::uuid AND org_id = $2::uuid
       RETURNING *`,
      [
        params.proposalId,
        params.orgId,
        params.status,
        params.approvedByUserId ?? null,
        params.previousStateJson ? JSON.stringify(params.previousStateJson) : null,
      ],
    );
    return res.rows[0] ?? null;
  }

  public async listWebhookEndpoints(orgId: string) {
    const res = await this.pool.query(
      `SELECT id, org_id, url, events, is_active, created_at, updated_at
       FROM webhook_endpoints WHERE org_id = $1 ORDER BY created_at DESC`,
      [orgId],
    );
    return res.rows;
  }

  public async createWebhookEndpoint(params: {
    orgId: string;
    url: string;
    secret: string;
    events: string[];
  }) {
    const res = await this.pool.query(
      `INSERT INTO webhook_endpoints (org_id, url, secret, events)
       VALUES ($1, $2, $3, $4::text[])
       RETURNING id, org_id, url, events, is_active, created_at`,
      [params.orgId, params.url, params.secret, params.events],
    );
    return res.rows[0]!;
  }

  public async recordInboundWebhookEvent(params: {
    orgId: string;
    provider: string;
    externalEventId: string;
    eventType: string;
    rawPayload: string;
  }): Promise<{ deduplicated: boolean; eventId: string }> {
    const payloadHash = createHash('sha256').update(params.rawPayload).digest('hex');
    const res = await this.pool.query<{ id: string }>(
      `INSERT INTO webhook_events (org_id, provider, external_event_id, event_type, payload_hash, status)
       VALUES ($1, $2, $3, $4, $5, 'processed')
       ON CONFLICT (provider, external_event_id) DO NOTHING
       RETURNING id`,
      [params.orgId, params.provider, params.externalEventId, params.eventType, payloadHash],
    );
    if ((res.rowCount ?? 0) === 0) {
      return { deduplicated: true, eventId: params.externalEventId };
    }
    return { deduplicated: false, eventId: res.rows[0]!.id };
  }
}
