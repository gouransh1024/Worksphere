import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { LlmGateway } from '../ai/llm/gateway.js';
import {
  assertToolAllowed,
  sanitizeRetrievedContext,
  TenantAiRateLimiter,
  validateAndGuardAiInput,
} from '../ai/security/guard.js';
import type { AppConfig } from '../config/env.js';
import { ConflictError, NotFoundError, ServiceUnavailableError, ValidationError } from '../domain/errors.js';
import type { UserRole } from '../domain/roles.js';
import type { AiOpsRepository } from '../repositories/aiOpsRepository.js';
import type { TaskRepository } from '../repositories/taskRepository.js';
import type { WorkspaceRepository } from '../repositories/workspaceRepository.js';
import type { AiRetrievalService } from './aiRetrievalService.js';
import type { CoreModulesService } from './coreModulesService.js';

const triageOutputSchema = z.object({
  category: z.string(),
  suggestedPriority: z.enum(['low', 'medium', 'high', 'urgent']),
  summary: z.string(),
  confidence: z.number().min(0).max(1),
  uncertainties: z.array(z.string()),
});

export class AiAssistantService {
  private readonly rateLimiter: TenantAiRateLimiter;

  constructor(
    private readonly retrievalService: AiRetrievalService,
    private readonly llmGateway: LlmGateway,
    private readonly aiOpsRepo: AiOpsRepository,
    private readonly taskRepo: TaskRepository,
    private readonly workspaceRepo: WorkspaceRepository,
    private readonly coreService: CoreModulesService,
    private readonly config: AppConfig,
  ) {
    this.rateLimiter = new TenantAiRateLimiter(config.AI_RATE_LIMIT_PER_MIN, 60_000);
  }

  public getStatus() {
    return {
      aiEnabled: this.config.AI_ENABLED,
      provider: this.config.AI_PROVIDER,
      embeddingVersion: this.config.AI_EMBEDDING_VERSION,
      chatModel: this.config.AI_CHAT_MODEL,
    };
  }

  public async answerQuestion(params: {
    orgId: string;
    userId: string;
    userRole: UserRole;
    question: string;
    signal?: AbortSignal;
  }) {
    if (!this.config.AI_ENABLED) {
      return {
        enabled: false,
        degradedReason: 'AI_DISABLED',
        answer:
          'WorkSphere AI Assistant is currently disabled. Core project management workflows remain fully available.',
        citations: [],
        confidence: 0,
        advisoryNotice: 'AI disabled',
      };
    }

    this.rateLimiter.checkAndRecord(params.orgId);
    const cleanQuestion = validateAndGuardAiInput(
      params.question,
      this.config.AI_MAX_INPUT_CHARS,
    );

    const lowerQ = cleanQuestion.toLowerCase();
    const mentionsTasks = /\btasks?\b/.test(lowerQ);
    const mentionsProjects = /\bprojects?\b/.test(lowerQ);
    const mentionsMilestones = /\bmilestones?\b/.test(lowerQ);
    const mentionsComments = /\bcomments?\b/.test(lowerQ);
    const isTaskOnlyOverview =
      mentionsTasks && !mentionsProjects && !mentionsMilestones && !mentionsComments;
    const isProjectOnlyOverview =
      mentionsProjects && !mentionsTasks && !mentionsMilestones && !mentionsComments;
    const isMilestoneOnlyOverview =
      mentionsMilestones && !mentionsTasks && !mentionsProjects && !mentionsComments;

    const sourceTypes = isTaskOnlyOverview
      ? (['task'] as const)
      : isProjectOnlyOverview
        ? (['project'] as const)
        : isMilestoneOnlyOverview
          ? (['milestone'] as const)
          : undefined;

    const retrieval = await this.retrievalService.search({
      orgId: params.orgId,
      userRole: params.userRole,
      query: cleanQuestion,
      limit: sourceTypes ? 10 : 5,
      ...(sourceTypes ? { sourceTypes: [...sourceTypes] } : {}),
    });

    const sanitizedChunks = retrieval.hits.map((hit) => ({
      sourceId: hit.sourceId,
      sourceType: hit.sourceType,
      title: hit.title,
      content: sanitizeRetrievedContext(hit.content),
      similarity: hit.similarity,
    }));

    const contextBlock =
      sanitizedChunks.length === 0
        ? 'NO_AUTHORIZED_CONTEXT_FOUND'
        : sanitizedChunks
            .map(
              (c) =>
                `[source:${c.sourceId}] (${c.sourceType}) ${c.title}: ${c.content}`,
            )
            .join('\n\n');

    const completion = await this.llmGateway.generate({
      orgId: params.orgId,
      promptId: 'assistant-qa',
      variables: {
        userRole: params.userRole,
        question: cleanQuestion,
        context: contextBlock,
      },
      contextChunks: sanitizedChunks,
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    });

    const topSimilarity = Math.max(0, sanitizedChunks[0]?.similarity ?? 0);
    const normalizedConfidence = (() => {
      if (sanitizedChunks.length === 0) return 0;
      const stop = new Set([
        'the', 'a', 'an', 'is', 'are', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
        'about', 'tell', 'me', 'us', 'my', 'our', 'can', 'you', 'what', 'which',
        'who', 'how', 'all', 'list', 'show', 'give', 'please', 'any', 'some',
      ]);
      const qTokens = lowerQ
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length > 1 && !stop.has(t));
      const combinedCorpus = sanitizedChunks
        .map((c) => `${c.sourceType} ${c.title} ${c.content}`.toLowerCase())
        .join(' ');
      const matched = qTokens.filter((t) => {
        const stem = t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t;
        return combinedCorpus.includes(t) || combinedCorpus.includes(stem);
      }).length;
      const coverage = qTokens.length > 0 ? matched / qTokens.length : 0.6;
      const blended = Math.max(topSimilarity, topSimilarity * 0.45 + coverage * 0.5);
      return Number(Math.max(0.35, Math.min(0.95, blended)).toFixed(2));
    })();

    return {
      enabled: true,
      messageId: randomUUID(),
      answer: completion.text,
      citations: sanitizedChunks.map((c) => ({
        sourceType: c.sourceType,
        sourceId: c.sourceId,
        title: c.title,
        similarity: Number(c.similarity.toFixed(4)),
      })),
      confidence: normalizedConfidence,
      model: completion.model,
      promptVersion: completion.promptVersion,
      usage: {
        promptTokens: completion.promptTokens,
        completionTokens: completion.completionTokens,
        estimatedCostUsd: completion.estimatedCostUsd,
        latencyMs: completion.latencyMs,
      },
      advisoryNotice:
        'AI-generated summary grounded in authorized workspace records; verify critical decisions directly.',
    };
  }

  public async triageTask(params: {
    orgId: string;
    title: string;
    description: string;
  }) {
    if (!this.config.AI_ENABLED) {
      throw new ServiceUnavailableError('AI triage is disabled via AI_ENABLED=false');
    }
    this.rateLimiter.checkAndRecord(params.orgId);

    const cleanTitle = validateAndGuardAiInput(params.title, 400);
    const cleanDesc = validateAndGuardAiInput(
      params.description || params.title,
      this.config.AI_MAX_INPUT_CHARS,
    );

    const completion = await this.llmGateway.generate({
      orgId: params.orgId,
      promptId: 'task-triage',
      variables: {
        title: cleanTitle,
        description: cleanDesc,
      },
    });

    const parsed = triageOutputSchema.parse(JSON.parse(completion.text));
    return {
      ...parsed,
      model: completion.model,
      promptVersion: completion.promptVersion,
    };
  }

  public recordFeedback(params: {
    orgId: string;
    userId: string;
    conversationId: string;
    messageId: string;
    rating: 'up' | 'down';
    correctionText?: string;
  }) {
    return this.aiOpsRepo.recordFeedback(params);
  }

  public async proposeAction(params: {
    orgId: string;
    requestedByUserId: string;
    actorRole: UserRole;
    agentThreadId: string;
    toolName: string;
    targetTaskId: string;
    proposedStatus?: string;
    proposedAssigneeId?: string | null;
    reason: string;
    idempotencyKey: string;
    requestId: string;
  }) {
    assertToolAllowed(params.toolName);
    const task = await this.taskRepo.getTaskById(params.orgId, params.targetTaskId);
    if (!task) {
      throw new NotFoundError('Target task not found in your organisation');
    }

    const proposal = await this.aiOpsRepo.createActionProposal({
      orgId: params.orgId,
      requestedByUserId: params.requestedByUserId,
      agentThreadId: params.agentThreadId,
      actionType: params.toolName,
      targetResourceType: 'task',
      targetResourceId: task.id,
      payloadJson: {
        expectedVersion: task.version,
        ...(params.proposedStatus !== undefined ? { status: params.proposedStatus } : {}),
        ...(params.proposedAssigneeId !== undefined
          ? { assigneeId: params.proposedAssigneeId }
          : {}),
        reason: params.reason,
      },
      previousStateJson: {
        status: task.status,
        assigneeId: task.assignee_id,
        version: task.version,
      },
      idempotencyKey: params.idempotencyKey,
    });

    await this.workspaceRepo.insertAuditLog({
      orgId: params.orgId,
      actorId: params.requestedByUserId,
      actorRole: params.actorRole,
      action: 'ai.proposal_created',
      resourceType: 'ai_action_proposal',
      resourceId: proposal.id,
      requestId: params.requestId,
      proposedByAgent: true,
      metadata: { toolName: params.toolName, targetTaskId: task.id },
    });

    return proposal;
  }

  public listProposals(orgId: string, status?: string) {
    return this.aiOpsRepo.listActionProposals(orgId, status);
  }

  /**
   * Human-in-the-Loop (HITL) approval / rejection / compensating rollback gate.
   * Writes immutable audit_logs with proposed_by_agent=true, approved_by_user_id, approved_at.
   */
  public async decideProposal(params: {
    orgId: string;
    proposalId: string;
    decision: 'approve' | 'reject' | 'compensate';
    approverId: string;
    approverRole: UserRole;
    requestId: string;
  }) {
    const proposal = await this.aiOpsRepo.getActionProposal(params.orgId, params.proposalId);
    if (!proposal) {
      throw new NotFoundError('AI action proposal not found');
    }

    if (params.decision === 'reject') {
      if (proposal.status !== 'pending') {
        throw new ConflictError(`Cannot reject proposal in status "${proposal.status}"`);
      }
      const rejected = await this.aiOpsRepo.updateProposalStatus({
        orgId: params.orgId,
        proposalId: proposal.id,
        status: 'rejected',
      });
      await this.workspaceRepo.insertAuditLog({
        orgId: params.orgId,
        actorId: params.approverId,
        actorRole: params.approverRole,
        action: 'ai.proposal_rejected',
        resourceType: 'ai_action_proposal',
        resourceId: proposal.id,
        requestId: params.requestId,
        proposedByAgent: true,
      });
      return rejected;
    }

    if (params.decision === 'compensate') {
      if (proposal.status !== 'executed') {
        throw new ConflictError('Only executed proposals can be compensated');
      }
      const prev = proposal.previous_state_json as {
        status?: string;
        assigneeId?: string | null;
      } | null;
      const latestTask = await this.taskRepo.getTaskById(
        params.orgId,
        proposal.target_resource_id,
      );
      if (!latestTask || !prev) {
        throw new ValidationError('Cannot compensate proposal: missing task or previous state');
      }
      await this.coreService.updateTaskOptimistic({
        orgId: params.orgId,
        taskId: latestTask.id,
        expectedVersion: latestTask.version,
        actorId: params.approverId,
        actorRole: params.approverRole,
        requestId: params.requestId,
        proposedByAgent: true,
        approvedByUserId: params.approverId,
        approvedAt: new Date(),
        patch: {
          ...(prev.status !== undefined ? { status: prev.status } : {}),
          ...(prev.assigneeId !== undefined ? { assigneeId: prev.assigneeId } : {}),
        },
      });
      return this.aiOpsRepo.updateProposalStatus({
        orgId: params.orgId,
        proposalId: proposal.id,
        status: 'compensated',
      });
    }

    // Approve & execute atomically using optimistic locking
    if (proposal.status !== 'pending') {
      throw new ConflictError(`Proposal is already "${proposal.status}"`);
    }

    const payload = proposal.payload_json as {
      expectedVersion?: number;
      status?: string;
      assigneeId?: string | null;
    };
    const currentTask = await this.taskRepo.getTaskById(
      params.orgId,
      proposal.target_resource_id,
    );
    if (!currentTask) {
      throw new NotFoundError('Target task no longer exists');
    }

    const approvedAt = new Date();
    const updatedTask = await this.coreService.updateTaskOptimistic({
      orgId: params.orgId,
      taskId: currentTask.id,
      expectedVersion: payload.expectedVersion ?? currentTask.version,
      actorId: params.approverId,
      actorRole: params.approverRole,
      requestId: params.requestId,
      proposedByAgent: true,
      approvedByUserId: params.approverId,
      approvedAt,
      patch: {
        ...(payload.status !== undefined ? { status: payload.status } : {}),
        ...(payload.assigneeId !== undefined ? { assigneeId: payload.assigneeId } : {}),
      },
    });

    const executed = await this.aiOpsRepo.updateProposalStatus({
      orgId: params.orgId,
      proposalId: proposal.id,
      status: 'executed',
      approvedByUserId: params.approverId,
    });

    return { proposal: executed, task: updatedTask };
  }
}
