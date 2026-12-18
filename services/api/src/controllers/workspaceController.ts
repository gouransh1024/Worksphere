import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import { ForbiddenError, UnauthorizedError } from '../domain/errors.js';
import { verifyWebhookSignature } from '../infra/providers.js';
import type { TenantRealtimeBroker } from '../infra/realtime.js';
import type { AiOpsRepository } from '../repositories/aiOpsRepository.js';
import {
  addTeamMemberSchema,
  createMilestoneSchema,
  createProjectSchema,
  createTeamSchema,
  createWebhookEndpointSchema,
  createWorkflowRuleSchema,
  paginationQuerySchema,
  upgradePlanSchema,
} from '../schemas/apiSchemas.js';
import type { CoreModulesService } from '../services/coreModulesService.js';
import { getRouteParam } from './paramHelper.js';

export class WorkspaceController {
  constructor(
    private readonly coreService: CoreModulesService,
    private readonly aiOpsRepo: AiOpsRepository,
    private readonly realtime: TenantRealtimeBroker,
    private readonly config: AppConfig,
  ) {}

  public getCurrentOrg = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const org = await this.coreService.getOrganisation(req.auth!.orgId);
      res.status(200).json({ organisation: org });
    } catch (error) {
      next(error);
    }
  };

  public upgradePlan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = upgradePlanSchema.parse(req.body);
      const auth = req.auth!;
      const result = await this.coreService.upgradePlan({
        orgId: auth.orgId,
        plan: body.plan,
        actorId: auth.userId,
        actorRole: auth.role,
        requestId: req.requestId,
      });
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };

  public listMembers = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const members = await this.coreService.listMembers(req.auth!.orgId);
      res.status(200).json({ members });
    } catch (error) {
      next(error);
    }
  };

  public listTeams = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const teams = await this.coreService.listTeams(req.auth!.orgId);
      res.status(200).json({ teams });
    } catch (error) {
      next(error);
    }
  };

  public createTeam = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = createTeamSchema.parse(req.body);
      const auth = req.auth!;
      const team = await this.coreService.createTeam({
        orgId: auth.orgId,
        name: body.name,
        description: body.description,
        actorId: auth.userId,
        actorRole: auth.role,
        requestId: req.requestId,
      });
      res.status(201).json({ team });
    } catch (error) {
      next(error);
    }
  };

  public addTeamMember = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = addTeamMemberSchema.parse(req.body);
      const teamId = getRouteParam(req, 'teamId');
      const member = await this.coreService.addTeamMember(req.auth!.orgId, teamId, body.userId);
      res.status(201).json({ member });
    } catch (error) {
      next(error);
    }
  };

  public listProjects = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { limit, offset } = paginationQuerySchema.parse(req.query);
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const projects = await this.coreService.listProjects(req.auth!.orgId, limit, offset, status);
      res.status(200).json({ projects, pagination: { limit, offset } });
    } catch (error) {
      next(error);
    }
  };

  public createProject = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = createProjectSchema.parse(req.body);
      const auth = req.auth!;
      const project = await this.coreService.createProject({
        orgId: auth.orgId,
        teamId: body.teamId,
        key: body.key,
        name: body.name,
        description: body.description,
        actorId: auth.userId,
        actorRole: auth.role,
        startDate: body.startDate,
        dueDate: body.dueDate,
        requestId: req.requestId,
      });
      res.status(201).json({ project });
    } catch (error) {
      next(error);
    }
  };

  public listMilestones = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
      const milestones = await this.coreService.listMilestones(req.auth!.orgId, projectId);
      res.status(200).json({ milestones });
    } catch (error) {
      next(error);
    }
  };

  public createMilestone = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = createMilestoneSchema.parse(req.body);
      const milestone = await this.coreService.createMilestone({
        orgId: req.auth!.orgId,
        ...body,
      });
      res.status(201).json({ milestone });
    } catch (error) {
      next(error);
    }
  };

  public listWorkflowRules = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const rules = await this.coreService.listWorkflowRules(req.auth!.orgId);
      res.status(200).json({ rules });
    } catch (error) {
      next(error);
    }
  };

  public createWorkflowRule = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = createWorkflowRuleSchema.parse(req.body);
      const rule = await this.coreService.createWorkflowRule({
        orgId: req.auth!.orgId,
        ...body,
        createdById: req.auth!.userId,
      });
      res.status(201).json({ rule });
    } catch (error) {
      next(error);
    }
  };

  public listNotifications = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const notifications = await this.coreService.listNotifications(
        req.auth!.orgId,
        req.auth!.userId,
      );
      res.status(200).json({ notifications });
    } catch (error) {
      next(error);
    }
  };

  public markNotificationRead = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const updated = await this.coreService.markNotificationRead(
        req.auth!.orgId,
        req.auth!.userId,
        getRouteParam(req, 'notificationId'),
      );
      res.status(200).json({ notification: updated });
    } catch (error) {
      next(error);
    }
  };

  public listActivity = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const taskId = typeof req.query.taskId === 'string' ? req.query.taskId : undefined;
      const activity = await this.coreService.listActivityTimeline(req.auth!.orgId, taskId);
      res.status(200).json({ activity });
    } catch (error) {
      next(error);
    }
  };

  public listAuditLogs = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { limit, offset } = paginationQuerySchema.parse(req.query);
      const auditLogs = await this.coreService.listAuditLogs(req.auth!.orgId, limit, offset);
      res.status(200).json({ auditLogs, pagination: { limit, offset } });
    } catch (error) {
      next(error);
    }
  };

  public getAnalytics = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const summary = await this.coreService.getAnalyticsSummary(req.auth!.orgId);

      // Enrich with Python FastAPI analytics service when available, degrade gracefully if offline
      let pythonMetrics: unknown = null;
      try {
        const resp = await fetch(
          `${this.config.PYTHON_AI_URL}/api/v1/analytics/org/${req.auth!.orgId}`,
          {
            headers: { 'X-Service-Token': this.config.INTERNAL_SERVICE_TOKEN },
            signal: AbortSignal.timeout(2500),
          },
        );
        if (resp.ok) {
          pythonMetrics = await resp.json();
        }
      } catch {
        pythonMetrics = null;
      }

      res.status(200).json({ summary, pythonAnalytics: pythonMetrics });
    } catch (error) {
      next(error);
    }
  };

  public streamEvents = (req: Request, res: Response): void => {
    if (!req.auth) {
      res.status(401).end();
      return;
    }
    const orgId = req.auth.orgId;
    const subId = this.realtime.subscribe(orgId, res);
    const keepAlive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      this.realtime.unsubscribe(orgId, subId);
    });
  };

  public listWebhookEndpoints = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const endpoints = await this.aiOpsRepo.listWebhookEndpoints(req.auth!.orgId);
      res.status(200).json({ endpoints });
    } catch (error) {
      next(error);
    }
  };

  public createWebhookEndpoint = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = createWebhookEndpointSchema.parse(req.body);
      const endpoint = await this.aiOpsRepo.createWebhookEndpoint({
        orgId: req.auth!.orgId,
        ...body,
      });
      res.status(201).json({ endpoint });
    } catch (error) {
      next(error);
    }
  };

  public receiveInboundWebhook = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const provider = getRouteParam(req, 'provider') || 'generic';
      const rawBody = JSON.stringify(req.body ?? {});
      const signature = req.header('x-worksphere-signature');

      if (!verifyWebhookSignature(rawBody, signature, this.config.WEBHOOK_HMAC_SECRET)) {
        throw new ForbiddenError('Invalid webhook HMAC signature');
      }

      const orgId = req.body?.orgId as string | undefined;
      const externalEventId = req.body?.eventId as string | undefined;
      const eventType = req.body?.eventType as string | undefined;
      if (!orgId || !externalEventId || !eventType) {
        throw new UnauthorizedError('Webhook payload missing orgId, eventId, or eventType');
      }

      const recorded = await this.aiOpsRepo.recordInboundWebhookEvent({
        orgId,
        provider,
        externalEventId,
        eventType,
        rawPayload: rawBody,
      });

      res.status(200).json(recorded);
    } catch (error) {
      next(error);
    }
  };
}
