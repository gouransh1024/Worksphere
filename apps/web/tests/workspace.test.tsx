import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AiAssistantPanel } from '../src/components/AiAssistantPanel';
import { AuthGate } from '../src/components/AuthGate';
import { WorkspaceShell } from '../src/components/WorkspaceShell';
import type { AuthSession } from '../src/lib/types';

function mockApiFetch() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          projects: [],
          tasks: [],
          notifications: [],
          aiEnabled: true,
          summary: {
            active_projects: 0,
            total_tasks: 0,
            todo_count: 0,
            in_progress_count: 0,
            in_review_count: 0,
            blocked_count: 0,
            done_count: 0,
            overdue_count: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  );
}

describe('WorkSphere Frontend Components', () => {
  it('renders accessible Sign In and Register tabs', () => {
    render(<AuthGate onAuthenticated={vi.fn()} />);
    expect(screen.getByRole('heading', { name: /sign in to your workspace/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/work email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /register org/i })).toBeInTheDocument();
  });

  it('shows graceful fallback when AI Assistant is disabled', () => {
    render(<AiAssistantPanel token="tok" aiEnabled={false} onSelectCitation={vi.fn()} />);
    expect(
      screen.getByText(/core project management workflows remain 100% operational/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ask ai/i })).toBeDisabled();
  });

  it('enforces read-only UI for auditor role and hides Create Project', () => {
    const fetchSpy = mockApiFetch();

    const auditorSession: AuthSession = {
      accessToken: 'jwt-auditor',
      refreshToken: 'ref-auditor',
      expiresIn: '15m',
      user: {
        userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
        orgId: '11111111-1111-4111-8111-111111111111',
        role: 'auditor',
        email: 'auditor@acme.example',
        fullName: 'Dana Auditor',
      },
    };

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <WorkspaceShell session={auditorSession} onLogout={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(screen.getByText(/auditor read-only view/i)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /create new project/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /create task/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /compliance audit logs/i })).toBeInTheDocument();
    fetchSpy.mockRestore();
  });

  it('shows Create New Project form for org_owner and hides it for team_member', () => {
    const fetchSpy = mockApiFetch();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const ownerSession: AuthSession = {
      accessToken: 'jwt-owner',
      refreshToken: 'ref-owner',
      expiresIn: '15m',
      user: {
        userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
        orgId: '11111111-1111-4111-8111-111111111111',
        role: 'org_owner',
        email: 'owner@acme.example',
        fullName: 'Alice Owner',
      },
    };

    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <WorkspaceShell session={ownerSession} onLogout={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { name: /create new project/i })).toBeInTheDocument();
    unmount();

    const memberSession: AuthSession = {
      ...ownerSession,
      user: { ...ownerSession.user, role: 'team_member', email: 'member@acme.example' },
    };
    render(
      <QueryClientProvider client={qc}>
        <WorkspaceShell session={memberSession} onLogout={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('heading', { name: /create new project/i })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /create task/i })).toBeInTheDocument();
    fetchSpy.mockRestore();
  });
});
