export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'WorkSphere Core Business & AI Gateway API',
    version: '1.0.0',
    description:
      'Multi-tenant B2B project management, RBAC, optimistic concurrency, workflow automation, and governed AI orchestration API.',
  },
  servers: [{ url: '/api/v1', description: 'WorkSphere API v1' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorEnvelope: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', example: 'CONFLICT' },
              message: { type: 'string' },
              details: { type: 'object' },
              requestId: { type: 'string' },
            },
            required: ['code', 'message', 'requestId'],
          },
        },
      },
      TaskUpdateInput: {
        type: 'object',
        required: ['version'],
        properties: {
          version: { type: 'integer', minimum: 1, example: 1 },
          title: { type: 'string' },
          description: { type: 'string' },
          status: {
            type: 'string',
            enum: ['todo', 'in_progress', 'in_review', 'blocked', 'done'],
          },
          priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
          assigneeId: { type: 'string', format: 'uuid', nullable: true },
        },
      },
      AiQueryInput: {
        type: 'object',
        required: ['question'],
        properties: {
          question: { type: 'string', example: 'What tasks are blocked by optimistic locking?' },
        },
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/auth/register': {
      post: {
        summary: 'Register a new organisation and owner account',
        security: [],
        responses: { '201': { description: 'Created session tokens' } },
      },
    },
    '/auth/login': {
      post: {
        summary: 'Authenticate and issue JWT + rotating HTTP-only refresh cookie',
        security: [],
        responses: { '200': { description: 'Authenticated session' } },
      },
    },
    '/auth/refresh': {
      post: {
        summary: 'Rotate refresh token with family reuse detection',
        security: [],
        responses: { '200': { description: 'Rotated session' } },
      },
    },
    '/projects': {
      get: { summary: 'List organisation projects (paginated)' },
      post: { summary: 'Create a project (PM/Owner/Admin)' },
    },
    '/tasks': {
      get: { summary: 'List organisation tasks with filters and pagination' },
      post: { summary: 'Create a task and index in pgvector' },
    },
    '/tasks/{taskId}': {
      get: { summary: 'Get task details' },
      patch: {
        summary: 'Update task with optimistic concurrency control (409 on version mismatch)',
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/TaskUpdateInput' } },
          },
        },
        responses: {
          '200': { description: 'Updated task with incremented version' },
          '409': { description: 'Version conflict with latest task state' },
        },
      },
    },
    '/audit-logs': {
      get: { summary: 'Read immutable organisation audit logs (auditor/owner/admin)' },
    },
    '/ai/query': {
      post: {
        summary: 'Grounded RAG Q&A scoped to caller tenant and RBAC role',
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/AiQueryInput' } },
          },
        },
      },
    },
    '/ai/proposals/{proposalId}/decision': {
      post: { summary: 'Human-in-the-loop approval, rejection, or compensation of AI write proposals' },
    },
    '/webhooks/inbound/{provider}': {
      post: {
        summary: 'HMAC-verified inbound webhook receiver with event-ID deduplication',
        security: [],
      },
    },
  },
};
