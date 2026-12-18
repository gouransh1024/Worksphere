'use client';

import { useState } from 'react';
import { AuthGate } from '@/components/AuthGate';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { apiRequest } from '@/lib/apiClient';
import type { AuthSession } from '@/lib/types';

export default function HomePage() {
  const [session, setSession] = useState<AuthSession | null>(null);

  const handleLogout = async () => {
    try {
      await apiRequest('/api/v1/auth/logout', {
        method: 'POST',
        body: { refreshToken: session?.refreshToken },
      });
    } catch {
      // Clear local session regardless
    }
    setSession(null);
  };

  if (!session) {
    return <AuthGate onAuthenticated={setSession} />;
  }

  return <WorkspaceShell session={session} onLogout={() => void handleLogout()} />;
}
