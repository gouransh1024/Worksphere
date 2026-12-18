import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Pool } from 'pg';
import swaggerUi from 'swagger-ui-express';
import { createEmbeddingProvider } from './ai/embeddings/index.js';
import { LlmGateway } from './ai/llm/gateway.js';
import type { AppConfig } from './config/env.js';
import { AiController } from './controllers/aiController.js';
import { AuthController } from './controllers/authController.js';
import { TaskController } from './controllers/taskController.js';
import { WorkspaceController } from './controllers/workspaceController.js';
import {
  type EmailProvider,
  LocalDiskStorageProvider,
  SandboxBillingProvider,
  SandboxEmailProvider,
  type StorageProvider,
} from './infra/providers.js';
import {
  BullMqNotificationQueue,
  InMemoryNotificationQueue,
  type JobQueueAdapter,
} from './infra/queue.js';
import { TenantRealtimeBroker } from './infra/realtime.js';
import { createAuthenticateMiddleware } from './middleware/auth.js';
import { errorHandlerMiddleware } from './middleware/errorHandler.js';
import {
  httpRequestDurationSeconds,
  httpRequestsTotal,
  metricsRegistry,
} from './middleware/metrics.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { openApiSpec } from './openapi/spec.js';
import { AiOpsRepository } from './repositories/aiOpsRepository.js';
import { AiVectorRepository } from './repositories/aiVectorRepository.js';
import { AuthRepository } from './repositories/authRepository.js';
import { TaskRepository } from './repositories/taskRepository.js';
import { WorkspaceRepository } from './repositories/workspaceRepository.js';
import { createV1Router } from './routes/v1Router.js';
import { AiAssistantService } from './services/aiAssistantService.js';
import { AiIngestionService } from './services/aiIngestionService.js';
import { AiRetrievalService } from './services/aiRetrievalService.js';
import { AuthService } from './services/authService.js';
import { CoreModulesService } from './services/coreModulesService.js';

export interface AppDependencies {
  pool: Pool;
  config: AppConfig;
  emailProvider?: EmailProvider;
  storageProvider?: StorageProvider;
  queueAdapter?: JobQueueAdapter;
  realtimeBroker?: TenantRealtimeBroker;
}

export interface AppRuntime {
  app: Express;
  realtime: TenantRealtimeBroker;
  queue: JobQueueAdapter;
  emailProvider: EmailProvider;
  close: () => Promise<void>;
}

export function createApp(deps: AppDependencies): AppRuntime {
  const { pool, config } = deps;
  const app = express();
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin: config.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '6mb' }));
  app.use(cookieParser());
  app.use(requestIdMiddleware);

  // Prometheus HTTP instrumentation
  app.use((req, res, next) => {
    const start = performance.now();
    res.on('finish', () => {
      const route = req.route?.path ? String(req.route.path) : req.path;
      const durationSec = (performance.now() - start) / 1000;
      httpRequestsTotal.inc({
        method: req.method,
        route,
        status: String(res.statusCode),
      });
      httpRequestDurationSeconds.observe({ method: req.method, route }, durationSec);
    });
    next();
  });

  // Infrastructure & Providers
  const realtime = deps.realtimeBroker ?? new TenantRealtimeBroker();
  const emailProvider = deps.emailProvider ?? new SandboxEmailProvider();
  const storageProvider =
    deps.storageProvider ?? new LocalDiskStorageProvider(config.STORAGE_LOCAL_DIR);
  const billingProvider = new SandboxBillingProvider();

  const queue: JobQueueAdapter =
    deps.queueAdapter ??
    (config.QUEUE_DRIVER === 'bullmq'
      ? new BullMqNotificationQueue(config.REDIS_URL, pool, {
          startWorker: true,
          onDelivered: async (payload) => {
            realtime.publish(payload.orgId, 'notification.created', {
              recipientId: payload.recipientId,
              title: payload.title,
              entityId: payload.entityId,
            });
          },
        })
      : new InMemoryNotificationQueue(pool, async (payload) => {
          realtime.publish(payload.orgId, 'notification.created', {
            recipientId: payload.recipientId,
            title: payload.title,
            entityId: payload.entityId,
          });
        }));

  // Repositories
  const authRepo = new AuthRepository(pool);
  const workspaceRepo = new WorkspaceRepository(pool);
  const taskRepo = new TaskRepository(pool);
  const aiVectorRepo = new AiVectorRepository(pool);
  const aiOpsRepo = new AiOpsRepository(pool);

  // AI Layer
  const embeddingProvider = createEmbeddingProvider(config);
  const aiIngestion = new AiIngestionService(aiVectorRepo, embeddingProvider, {
    defaultRetentionDays: config.AI_DEFAULT_RETENTION_DAYS,
  });
  const aiRetrieval = new AiRetrievalService(
    aiVectorRepo,
    embeddingProvider,
    config.AI_ENABLED,
  );
  const llmGateway = new LlmGateway(config);

  // Services
  const authService = new AuthService(authRepo, workspaceRepo, emailProvider, config);
  const coreService = new CoreModulesService(
    workspaceRepo,
    taskRepo,
    queue,
    realtime,
    storageProvider,
    billingProvider,
    aiIngestion,
    config.AI_ENABLED,
  );
  const aiAssistantService = new AiAssistantService(
    aiRetrieval,
    llmGateway,
    aiOpsRepo,
    taskRepo,
    workspaceRepo,
    coreService,
    config,
  );

  // Controllers
  const authenticate = createAuthenticateMiddleware(pool);
  const authController = new AuthController(authService, authRepo, config);
  const workspaceController = new WorkspaceController(
    coreService,
    aiOpsRepo,
    realtime,
    config,
  );
  const taskController = new TaskController(coreService);
  const aiController = new AiController(aiAssistantService, config);

  // Health, Readiness, Metrics & OpenAPI Docs
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'worksphere-api' });
  });

  app.get('/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.status(200).json({ status: 'ready', postgres: 'connected', aiEnabled: config.AI_ENABLED });
    } catch {
      res.status(503).json({ status: 'not_ready', postgres: 'disconnected' });
    }
  });

  app.get('/metrics', async (_req, res) => {
    res.setHeader('Content-Type', metricsRegistry.contentType);
    res.status(200).send(await metricsRegistry.metrics());
  });

  app.get('/api/openapi.json', (_req, res) => {
    res.status(200).json(openApiSpec);
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.use(
    '/api/v1',
    createV1Router({
      authenticate,
      authController,
      workspaceController,
      taskController,
      aiController,
    }),
  );

  app.use(errorHandlerMiddleware);

  return {
    app,
    realtime,
    queue,
    emailProvider,
    close: async () => {
      realtime.closeAll();
      await queue.close();
    },
  };
}
