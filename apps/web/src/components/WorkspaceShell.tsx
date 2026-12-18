'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCircle2, FolderKanban, ShieldCheck, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ApiClientError, apiRequest, getApiBaseUrl } from '@/lib/apiClient';
import type {
  AiProposalItem,
  AuditLogItem,
  AuthSession,
  NotificationItem,
  ProjectItem,
  TaskItem,
} from '@/lib/types';
import { AiAssistantPanel } from './AiAssistantPanel';
import { ConflictDialog } from './ConflictDialog';

const createTaskFormSchema = z.object({
  projectId: z.string().uuid('Select a project'),
  title: z.string().min(2, 'Task title is required').max(260),
  description: z.string().max(5000).default(''),
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
});

type CreateTaskForm = z.infer<typeof createTaskFormSchema>;

interface WorkspaceShellProps {
  session: AuthSession;
  onLogout: () => void;
}

type TabId = 'board' | 'analytics' | 'proposals' | 'audit';

export function WorkspaceShell({ session, onLogout }: WorkspaceShellProps) {
  const queryClient = useQueryClient();
  const { user, accessToken } = session;
  const isAuditor = user.role === 'auditor';
  const canAudit =
    user.role === 'auditor' || user.role === 'org_owner' || user.role === 'platform_admin';
  const canApproveAi =
    user.role === 'project_manager' ||
    user.role === 'org_owner' ||
    user.role === 'platform_admin';

  const [activeTab, setActiveTab] = useState<TabId>('board');
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<'connecting' | 'live' | 'offline'>('connecting');
  const [conflictState, setConflictState] = useState<{
    expectedVersion: number;
    latestTask: TaskItem;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [triageHint, setTriageHint] = useState<string | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['projects', user.orgId],
    queryFn: () => apiRequest<{ projects: ProjectItem[] }>('/api/v1/projects', { token: accessToken }),
  });

  const tasksQuery = useQuery({
    queryKey: ['tasks', user.orgId],
    queryFn: () => apiRequest<{ tasks: TaskItem[] }>('/api/v1/tasks', { token: accessToken }),
  });

  const analyticsQuery = useQuery({
    queryKey: ['analytics', user.orgId],
    queryFn: () =>
      apiRequest<{
        summary: {
          total_tasks: number;
          todo_count: number;
          in_progress_count: number;
          blocked_count: number;
          done_count: number;
          overdue_count: number;
          active_projects: number;
        };
      }>('/api/v1/analytics/summary', { token: accessToken }),
  });

  const notificationsQuery = useQuery({
    queryKey: ['notifications', user.orgId],
    queryFn: () =>
      apiRequest<{ notifications: NotificationItem[] }>('/api/v1/notifications', {
        token: accessToken,
      }),
  });

  const aiStatusQuery = useQuery({
    queryKey: ['ai-status', user.orgId],
    queryFn: () =>
      apiRequest<{ aiEnabled: boolean; provider: string }>('/api/v1/ai/status', {
        token: accessToken,
      }),
  });

  const proposalsQuery = useQuery({
    queryKey: ['ai-proposals', user.orgId],
    enabled: activeTab === 'proposals',
    queryFn: () =>
      apiRequest<{ proposals: AiProposalItem[] }>('/api/v1/ai/proposals', {
        token: accessToken,
      }),
  });

  const auditQuery = useQuery({
    queryKey: ['audit-logs', user.orgId],
    enabled: canAudit && activeTab === 'audit',
    queryFn: () =>
      apiRequest<{ auditLogs: AuditLogItem[] }>('/api/v1/audit-logs', {
        token: accessToken,
      }),
  });

  // Tenant-scoped SSE subscription using fetch stream with Authorization header
  useEffect(() => {
    const controller = new AbortController();
    let mounted = true;

    async function connectSse() {
      try {
        const res = await fetch(`${getApiBaseUrl()}/api/v1/events/stream`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          if (mounted) setLiveStatus('offline');
          return;
        }
        if (mounted) setLiveStatus('live');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (mounted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          if (buffer.includes('task.') || buffer.includes('project.') || buffer.includes('notification.')) {
            void queryClient.invalidateQueries({ queryKey: ['tasks', user.orgId] });
            void queryClient.invalidateQueries({ queryKey: ['notifications', user.orgId] });
            void queryClient.invalidateQueries({ queryKey: ['analytics', user.orgId] });
            buffer = '';
          }
        }
      } catch {
        if (mounted && !controller.signal.aborted) {
          setLiveStatus('offline');
        }
      }
    }

    void connectSse();
    return () => {
      mounted = false;
      controller.abort();
    };
  }, [accessToken, queryClient, user.orgId]);

  const taskForm = useForm<CreateTaskForm>({
    resolver: zodResolver(createTaskFormSchema),
    defaultValues: {
      projectId: projectsQuery.data?.projects[0]?.id ?? '',
      title: '',
      description: '',
      priority: 'medium',
    },
  });

  useEffect(() => {
    const firstProjectId = projectsQuery.data?.projects[0]?.id;
    if (firstProjectId && !taskForm.getValues('projectId')) {
      taskForm.setValue('projectId', firstProjectId);
    }
  }, [projectsQuery.data, taskForm]);

  const handleCreateTask = async (values: CreateTaskForm) => {
    setStatusMessage(null);
    const res = await apiRequest<{ task: TaskItem }>('/api/v1/tasks', {
      method: 'POST',
      token: accessToken,
      body: values,
    });
    taskForm.reset({ projectId: values.projectId, title: '', description: '', priority: 'medium' });
    setTriageHint(null);
    setStatusMessage(`Created task "${res.task.title}" (v${res.task.version})`);
    await queryClient.invalidateQueries({ queryKey: ['tasks', user.orgId] });
    await queryClient.invalidateQueries({ queryKey: ['analytics', user.orgId] });
  };

  const handleRunAiTriage = async () => {
    const title = taskForm.getValues('title').trim();
    if (!title) return;
    try {
      const triage = await apiRequest<{
        category: string;
        suggestedPriority: 'low' | 'medium' | 'high' | 'urgent';
        summary: string;
        confidence: number;
      }>('/api/v1/ai/triage', {
        method: 'POST',
        token: accessToken,
        body: { title, description: taskForm.getValues('description') },
      });
      taskForm.setValue('priority', triage.suggestedPriority);
      setTriageHint(
        `AI Triage (${triage.category}, ${Math.round(triage.confidence * 100)}% conf): ${triage.summary}`,
      );
    } catch {
      setTriageHint('AI triage unavailable; select priority manually.');
    }
  };

  const handleTaskStatusChange = async (
    task: TaskItem,
    nextStatus: TaskItem['status'],
    overrideVersion?: number,
  ) => {
    setStatusMessage(null);
    const expectedVersion = overrideVersion ?? task.version;
    try {
      const updated = await apiRequest<{ task: TaskItem }>(`/api/v1/tasks/${task.id}`, {
        method: 'PATCH',
        token: accessToken,
        body: { version: expectedVersion, status: nextStatus },
      });
      setStatusMessage(`Updated "${updated.task.title}" to ${updated.task.status} (v${updated.task.version})`);
      await queryClient.invalidateQueries({ queryKey: ['tasks', user.orgId] });
      await queryClient.invalidateQueries({ queryKey: ['analytics', user.orgId] });
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        const details = err.details as { latestTask?: TaskItem } | undefined;
        if (details?.latestTask) {
          setConflictState({ expectedVersion, latestTask: details.latestTask });
          return;
        }
      }
      setStatusMessage(err instanceof Error ? err.message : 'Failed to update task');
    }
  };

  const handleProposalDecision = async (
    proposalId: string,
    decision: 'approve' | 'reject' | 'compensate',
  ) => {
    await apiRequest(`/api/v1/ai/proposals/${proposalId}/decision`, {
      method: 'POST',
      token: accessToken,
      body: { decision },
    });
    await queryClient.invalidateQueries({ queryKey: ['ai-proposals', user.orgId] });
    await queryClient.invalidateQueries({ queryKey: ['tasks', user.orgId] });
    setStatusMessage(`Proposal ${decision} recorded with HITL audit trail.`);
  };

  const projects = projectsQuery.data?.projects ?? [];
  const tasks = tasksQuery.data?.tasks ?? [];
  const notifications = notificationsQuery.data?.notifications ?? [];
  const unreadCount = notifications.filter((n) => !n.read_at).length;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-3">
            <FolderKanban className="h-6 w-6 text-blue-700" aria-hidden="true" />
            <div>
              <p className="text-base font-bold text-slate-900">WorkSphere</p>
              <p className="text-xs text-slate-600">
                {user.fullName} · <span className="font-semibold uppercase">{user.role}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                liveStatus === 'live'
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              <span className="h-2 w-2 rounded-full bg-current" aria-hidden="true" />
              SSE {liveStatus}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
              <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              {unreadCount} unread
            </span>
            <button
              type="button"
              onClick={onLogout}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Sign out
            </button>
          </div>
        </div>

        <nav aria-label="Workspace Sections" className="mx-auto flex max-w-7xl gap-2 px-4 pb-2">
          <button
            type="button"
            onClick={() => setActiveTab('board')}
            aria-current={activeTab === 'board' ? 'page' : undefined}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
              activeTab === 'board' ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Projects & Tasks
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('analytics')}
            aria-current={activeTab === 'analytics' ? 'page' : undefined}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
              activeTab === 'analytics'
                ? 'bg-blue-700 text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Analytics
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('proposals')}
            aria-current={activeTab === 'proposals' ? 'page' : undefined}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
              activeTab === 'proposals'
                ? 'bg-blue-700 text-white'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            AI HITL Proposals
          </button>
          {canAudit && (
            <button
              type="button"
              onClick={() => setActiveTab('audit')}
              aria-current={activeTab === 'audit' ? 'page' : undefined}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                activeTab === 'audit'
                  ? 'bg-blue-700 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              Compliance Audit Logs
            </button>
          )}
        </nav>
      </header>

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 py-6 lg:grid-cols-3">
        <main id="main-content" className="space-y-6 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 tabIndex={-1} className="text-xl font-bold text-slate-900">
              {activeTab === 'board' && 'Workspace Tasks & Projects'}
              {activeTab === 'analytics' && 'Delivery & Workload Analytics'}
              {activeTab === 'proposals' && 'AI Human-in-the-Loop Action Queue'}
              {activeTab === 'audit' && 'Immutable Compliance Audit Logs'}
            </h1>
            {isAuditor && (
              <span className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Auditor Read-Only View
              </span>
            )}
          </div>

          {statusMessage && (
            <div role="status" className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-900">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              {statusMessage}
            </div>
          )}

          {activeTab === 'board' && (
            <>
              {!isAuditor && (
                <section aria-labelledby="create-task-heading" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                  <h2 id="create-task-heading" className="text-sm font-semibold text-slate-900">
                    Create Task
                  </h2>
                  <form onSubmit={taskForm.handleSubmit(handleCreateTask)} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="task-project" className="block text-xs font-medium text-slate-700">
                        Project
                      </label>
                      <select
                        id="task-project"
                        className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-2 text-xs"
                        {...taskForm.register('projectId')}
                      >
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.key} — {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="task-priority" className="block text-xs font-medium text-slate-700">
                        Priority
                      </label>
                      <select
                        id="task-priority"
                        className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-2 text-xs"
                        {...taskForm.register('priority')}
                      >
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="urgent">Urgent</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="task-title" className="block text-xs font-medium text-slate-700">
                        Task Title
                      </label>
                      <input
                        id="task-title"
                        type="text"
                        className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                        {...taskForm.register('title')}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="task-desc" className="block text-xs font-medium text-slate-700">
                        Description
                      </label>
                      <textarea
                        id="task-desc"
                        rows={2}
                        className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-xs"
                        {...taskForm.register('description')}
                      />
                    </div>
                    {triageHint && (
                      <p className="sm:col-span-2 rounded bg-blue-50 p-2 text-xs text-blue-900">
                        {triageHint}
                      </p>
                    )}
                    <div className="flex gap-2 sm:col-span-2">
                      <button
                        type="submit"
                        disabled={taskForm.formState.isSubmitting || projects.length === 0}
                        className="rounded-md bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                      >
                        Create Task
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRunAiTriage()}
                        className="rounded-md border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Suggest Priority (AI)
                      </button>
                    </div>
                  </form>
                </section>
              )}

              <section aria-labelledby="task-list-heading" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 id="task-list-heading" className="text-sm font-semibold text-slate-900">
                  Tasks ({tasks.length})
                </h2>
                {tasksQuery.isLoading ? (
                  <p className="mt-3 text-xs text-slate-500">Loading tasks...</p>
                ) : tasks.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-500">No tasks in this workspace yet.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-200">
                    {tasks.map((task) => (
                      <li
                        key={task.id}
                        className={`py-3 transition-colors ${
                          highlightedTaskId === task.id ? 'rounded-md bg-blue-50 px-2' : ''
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">{task.title}</p>
                            <p className="mt-0.5 text-xs text-slate-600">{task.description}</p>
                            <p className="mt-1 text-[11px] text-slate-500">
                              Version: <span className="font-mono font-semibold">v{task.version}</span> · Priority:{' '}
                              <span className="uppercase">{task.priority}</span>
                            </p>
                          </div>

                          <div className="flex items-center gap-2">
                            <label htmlFor={`status-${task.id}`} className="sr-only">
                              Status for {task.title}
                            </label>
                            <select
                              id={`status-${task.id}`}
                              disabled={isAuditor}
                              value={task.status}
                              onChange={(e) =>
                                void handleTaskStatusChange(
                                  task,
                                  e.target.value as TaskItem['status'],
                                )
                              }
                              className="rounded border border-slate-300 px-2 py-1 text-xs disabled:bg-slate-100"
                            >
                              <option value="todo">To Do</option>
                              <option value="in_progress">In Progress</option>
                              <option value="in_review">In Review</option>
                              <option value="blocked">Blocked</option>
                              <option value="done">Done</option>
                            </select>

                            {!isAuditor && task.version > 1 && (
                              <button
                                type="button"
                                onClick={() => void handleTaskStatusChange(task, 'done', 1)}
                                className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900"
                              >
                                Test 409 (v1)
                              </button>
                            )}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}

          {activeTab === 'analytics' && (
            <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {[
                { label: 'Active Projects', value: analyticsQuery.data?.summary.active_projects ?? 0 },
                { label: 'Total Tasks', value: analyticsQuery.data?.summary.total_tasks ?? 0 },
                { label: 'Blocked', value: analyticsQuery.data?.summary.blocked_count ?? 0 },
                { label: 'Done', value: analyticsQuery.data?.summary.done_count ?? 0 },
              ].map((stat) => (
                <div key={stat.label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="text-xs text-slate-600">{stat.label}</p>
                  <p className="mt-1 text-2xl font-bold text-slate-900">{stat.value}</p>
                </div>
              ))}
            </section>
          )}

          {activeTab === 'proposals' && (
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-blue-700" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-slate-900">Agent Write Proposals</h2>
              </div>
              <ul className="mt-3 divide-y divide-slate-200">
                {(proposalsQuery.data?.proposals ?? []).map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900">
                        {p.action_type} · <span className="uppercase">{p.status}</span>
                      </p>
                      <p className="text-slate-600">{p.payload_json?.reason}</p>
                    </div>
                    {canApproveAi && p.status === 'pending' && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void handleProposalDecision(p.id, 'approve')}
                          className="rounded bg-emerald-700 px-2.5 py-1 font-medium text-white"
                        >
                          Approve & Execute
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleProposalDecision(p.id, 'reject')}
                          className="rounded border border-slate-300 px-2.5 py-1 font-medium"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                    {canApproveAi && p.status === 'executed' && (
                      <button
                        type="button"
                        onClick={() => void handleProposalDecision(p.id, 'compensate')}
                        className="rounded border border-amber-400 bg-amber-50 px-2.5 py-1 font-medium text-amber-900"
                      >
                        Rollback / Compensate
                      </button>
                    )}
                  </li>
                ))}
                {(proposalsQuery.data?.proposals ?? []).length === 0 && (
                  <li className="py-4 text-xs text-slate-500">No AI proposals queued.</li>
                )}
              </ul>
            </section>
          )}

          {activeTab === 'audit' && canAudit && (
            <section className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <table className="w-full text-left text-xs">
                <caption className="mb-2 text-left text-sm font-semibold text-slate-900">
                  Organisation Audit Trail
                </caption>
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th scope="col" className="py-2 pr-3">Action</th>
                    <th scope="col" className="py-2 pr-3">Role</th>
                    <th scope="col" className="py-2 pr-3">AI HITL</th>
                    <th scope="col" className="py-2">Request ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(auditQuery.data?.auditLogs ?? []).map((log) => (
                    <tr key={log.id}>
                      <td className="py-2 pr-3 font-medium text-slate-900">{log.action}</td>
                      <td className="py-2 pr-3">{log.actor_role}</td>
                      <td className="py-2 pr-3">
                        {log.proposed_by_agent ? `Approved (${log.approved_by_user_id ? 'Yes' : 'Pending'})` : 'Human'}
                      </td>
                      <td className="py-2 font-mono text-[11px] text-slate-500">{log.request_id}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </main>

        <div className="lg:col-span-1">
          <AiAssistantPanel
            token={accessToken}
            aiEnabled={aiStatusQuery.data?.aiEnabled ?? true}
            onSelectCitation={(sourceId) => {
              setActiveTab('board');
              setHighlightedTaskId(sourceId);
            }}
          />
        </div>
      </div>

      <ConflictDialog
        conflict={conflictState}
        onDismiss={() => setConflictState(null)}
        onReloadLatest={(latest) => {
          setConflictState(null);
          setStatusMessage(`Reloaded "${latest.title}" at version v${latest.version}.`);
          void queryClient.invalidateQueries({ queryKey: ['tasks', user.orgId] });
        }}
      />
    </div>
  );
}
