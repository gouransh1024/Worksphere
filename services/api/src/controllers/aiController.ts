import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import {
  aiAgentRunSchema,
  aiFeedbackSchema,
  aiProposalDecisionSchema,
  aiProposalSchema,
  aiQuerySchema,
  aiTriageSchema,
} from '../schemas/apiSchemas.js';
import type { AiAssistantService } from '../services/aiAssistantService.js';
import { getRouteParam } from './paramHelper.js';

export class AiController {
  constructor(
    private readonly aiService: AiAssistantService,
    private readonly config: AppConfig,
  ) {}

  public status = (_req: Request, res: Response): void => {
    res.status(200).json(this.aiService.getStatus());
  };

  public query = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    try {
      const body = aiQuerySchema.parse(req.body);
      const auth = req.auth!;
      const result = await this.aiService.answerQuestion({
        orgId: auth.orgId,
        userId: auth.userId,
        userRole: auth.role,
        question: body.question,
        signal: controller.signal,
      });
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };

  public streamQuery = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    try {
      const body = aiQuerySchema.parse(req.body);
      const auth = req.auth!;
      const result = await this.aiService.answerQuestion({
        orgId: auth.orgId,
        userId: auth.userId,
        userRole: auth.role,
        question: body.question,
        signal: controller.signal,
      });

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const words = result.answer.split(/(\s+)/);
      for (let i = 0; i < words.length; i += 4) {
        if (controller.signal.aborted || res.writableEnded) break;
        const delta = words.slice(i, i + 4).join('');
        res.write(`event: delta\ndata: ${JSON.stringify({ delta })}\n\n`);
      }

      if (!res.writableEnded) {
        res.write(`event: done\ndata: ${JSON.stringify(result)}\n\n`);
        res.end();
      }
    } catch (error) {
      if (!res.headersSent) {
        next(error);
      } else if (!res.writableEnded) {
        res.write(
          `event: error\ndata: ${JSON.stringify({ message: error instanceof Error ? error.message : 'Stream failed' })}\n\n`,
        );
        res.end();
      }
    }
  };

  public triage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = aiTriageSchema.parse(req.body);
      const result = await this.aiService.triageTask({
        orgId: req.auth!.orgId,
        title: body.title,
        description: body.description,
      });
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };

  public feedback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = aiFeedbackSchema.parse(req.body);
      const record = await this.aiService.recordFeedback({
        orgId: req.auth!.orgId,
        userId: req.auth!.userId,
        conversationId: body.conversationId,
        messageId: body.messageId,
        rating: body.rating,
        ...(body.correctionText !== undefined ? { correctionText: body.correctionText } : {}),
      });
      res.status(201).json({ feedback: record });
    } catch (error) {
      next(error);
    }
  };

  public createProposal = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = aiProposalSchema.parse(req.body);
      const auth = req.auth!;
      const proposal = await this.aiService.proposeAction({
        orgId: auth.orgId,
        requestedByUserId: auth.userId,
        actorRole: auth.role,
        agentThreadId: body.agentThreadId,
        toolName: body.toolName,
        targetTaskId: body.targetTaskId,
        ...(body.proposedStatus !== undefined ? { proposedStatus: body.proposedStatus } : {}),
        ...(body.proposedAssigneeId !== undefined
          ? { proposedAssigneeId: body.proposedAssigneeId }
          : {}),
        reason: body.reason,
        idempotencyKey: body.idempotencyKey,
        requestId: req.requestId,
      });
      res.status(201).json({ proposal });
    } catch (error) {
      next(error);
    }
  };

  public listProposals = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const proposals = await this.aiService.listProposals(req.auth!.orgId, status);
      res.status(200).json({ proposals });
    } catch (error) {
      next(error);
    }
  };

  public decideProposal = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = aiProposalDecisionSchema.parse(req.body);
      const auth = req.auth!;
      const result = await this.aiService.decideProposal({
        orgId: auth.orgId,
        proposalId: getRouteParam(req, 'proposalId'),
        decision: body.decision,
        approverId: auth.userId,
        approverRole: auth.role,
        requestId: req.requestId,
      });
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };

  public runAgent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = aiAgentRunSchema.parse(req.body);
      const auth = req.auth!;

      if (!this.config.AI_ENABLED) {
        res.status(200).json({
          enabled: false,
          status: 'degraded',
          message: 'AI agent is disabled via AI_ENABLED=false',
        });
        return;
      }

      try {
        const resp = await fetch(`${this.config.PYTHON_AI_URL}/api/v1/agent/run`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Service-Token': this.config.INTERNAL_SERVICE_TOKEN,
            'X-Request-ID': req.requestId,
          },
          body: JSON.stringify({
            org_id: auth.orgId,
            user_id: auth.userId,
            user_role: auth.role,
            goal: body.goal,
            thread_id: body.threadId,
          }),
          signal: AbortSignal.timeout(this.config.AI_REQUEST_TIMEOUT_MS),
        });

        if (resp.ok) {
          const data = await resp.json();
          res.status(200).json(data);
          return;
        }
      } catch {
        // Fallback cleanly to Node grounded assistant when Python AI service is unreachable
      }

      const fallback = await this.aiService.answerQuestion({
        orgId: auth.orgId,
        userId: auth.userId,
        userRole: auth.role,
        question: body.goal,
      });
      res.status(200).json({
        status: 'fallback_completed',
        ...fallback,
      });
    } catch (error) {
      next(error);
    }
  };
}
