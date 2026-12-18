import type { NextFunction, Request, Response } from 'express';
import {
  createCommentSchema,
  createSubtaskSchema,
  createTaskSchema,
  paginationQuerySchema,
  toggleSubtaskSchema,
  updateTaskSchema,
  uploadAttachmentSchema,
} from '../schemas/apiSchemas.js';
import type { CoreModulesService } from '../services/coreModulesService.js';
import { getRouteParam } from './paramHelper.js';

export class TaskController {
  constructor(private readonly coreService: CoreModulesService) {}

  public listTasks = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { limit, offset } = paginationQuerySchema.parse(req.query);
      const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const assigneeId =
        typeof req.query.assigneeId === 'string' ? req.query.assigneeId : undefined;

      const tasks = await this.coreService.listTasks({
        orgId: req.auth!.orgId,
        ...(projectId !== undefined ? { projectId } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(assigneeId !== undefined ? { assigneeId } : {}),
        limit,
        offset,
      });
      res.status(200).json({ tasks, pagination: { limit, offset } });
    } catch (error) {
      next(error);
    }
  };

  public getTask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const task = await this.coreService.getTask(req.auth!.orgId, getRouteParam(req, 'taskId'));
      res.status(200).json({ task });
    } catch (error) {
      next(error);
    }
  };

  public createTask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = createTaskSchema.parse(req.body);
      const auth = req.auth!;
      const task = await this.coreService.createTask({
        orgId: auth.orgId,
        projectId: body.projectId,
        milestoneId: body.milestoneId,
        title: body.title,
        description: body.description,
        status: body.status,
        priority: body.priority,
        assigneeId: body.assigneeId,
        actorId: auth.userId,
        actorRole: auth.role,
        dueDate: body.dueDate ? new Date(body.dueDate) : null,
        estimatedHours: body.estimatedHours,
        requestId: req.requestId,
      });
      res.status(201).json({ task });
    } catch (error) {
      next(error);
    }
  };

  public updateTask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = updateTaskSchema.parse(req.body);
      const auth = req.auth!;
      const task = await this.coreService.updateTaskOptimistic({
        orgId: auth.orgId,
        taskId: getRouteParam(req, 'taskId'),
        expectedVersion: body.version,
        actorId: auth.userId,
        actorRole: auth.role,
        requestId: req.requestId,
        patch: {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId } : {}),
          ...(body.milestoneId !== undefined ? { milestoneId: body.milestoneId } : {}),
          ...(body.dueDate !== undefined
            ? { dueDate: body.dueDate ? new Date(body.dueDate) : null }
            : {}),
          ...(body.estimatedHours !== undefined ? { estimatedHours: body.estimatedHours } : {}),
        },
      });
      res.status(200).json({ task });
    } catch (error) {
      next(error);
    }
  };

  public listSubtasks = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const subtasks = await this.coreService.listSubtasks(
        req.auth!.orgId,
        getRouteParam(req, 'taskId'),
      );
      res.status(200).json({ subtasks });
    } catch (error) {
      next(error);
    }
  };

  public createSubtask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = createSubtaskSchema.parse(req.body);
      const subtask = await this.coreService.createSubtask({
        orgId: req.auth!.orgId,
        taskId: getRouteParam(req, 'taskId'),
        ...body,
      });
      res.status(201).json({ subtask });
    } catch (error) {
      next(error);
    }
  };

  public toggleSubtask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = toggleSubtaskSchema.parse(req.body);
      const subtask = await this.coreService.toggleSubtask(
        req.auth!.orgId,
        getRouteParam(req, 'taskId'),
        getRouteParam(req, 'subtaskId'),
        body.isCompleted,
      );
      res.status(200).json({ subtask });
    } catch (error) {
      next(error);
    }
  };

  public listComments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const comments = await this.coreService.listComments(
        req.auth!.orgId,
        getRouteParam(req, 'taskId'),
      );
      res.status(200).json({ comments });
    } catch (error) {
      next(error);
    }
  };

  public createComment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = createCommentSchema.parse(req.body);
      const comment = await this.coreService.createComment({
        orgId: req.auth!.orgId,
        taskId: getRouteParam(req, 'taskId'),
        authorId: req.auth!.userId,
        body: body.body,
      });
      res.status(201).json({ comment });
    } catch (error) {
      next(error);
    }
  };

  public listAttachments = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const attachments = await this.coreService.listAttachments(
        req.auth!.orgId,
        getRouteParam(req, 'taskId'),
      );
      res.status(200).json({ attachments });
    } catch (error) {
      next(error);
    }
  };

  public uploadAttachment = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = uploadAttachmentSchema.parse(req.body);
      const attachment = await this.coreService.uploadAttachment({
        orgId: req.auth!.orgId,
        taskId: getRouteParam(req, 'taskId'),
        uploadedById: req.auth!.userId,
        ...body,
      });
      res.status(201).json({ attachment });
    } catch (error) {
      next(error);
    }
  };
}
