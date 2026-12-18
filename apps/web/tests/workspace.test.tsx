import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AiAssistantPanel } from '../src/components/AiAssistantPanel';
import { AuthGate } from '../src/components/AuthGate';
import { WorkspaceShell } from '../src/components/WorkspaceShell';
import type { AuthSession } from '../src/lib/types';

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

  it('enforces read-only UI for auditor role', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            projects: [],
            tasks: [],
            notifications: [],
            aiEnabled: true,
            summary: { active_projects: 0, total_tasks: 0, blocked_count: 0, done_count: 0 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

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
    expect(screen.queryByRole('heading', { name: /create task/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /compliance audit logs/i })).toBeInTheDocument();
    fetchSpy.mockRestore();
  });
});
