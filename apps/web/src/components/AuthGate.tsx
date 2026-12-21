'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ApiClientError, apiRequest, getApiBaseUrl } from '@/lib/apiClient';
import type { AuthSession } from '@/lib/types';

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

const registerSchema = z.object({
  orgName: z.string().min(2, 'Organisation name must be at least 2 characters'),
  orgSlug: z
    .string()
    .min(2)
    .regex(/^[a-z0-9-]+$/i, 'Slug may only contain letters, numbers, and hyphens'),
  fullName: z.string().min(2, 'Full name is required'),
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

type LoginForm = z.infer<typeof loginSchema>;
type RegisterForm = z.infer<typeof registerSchema>;

interface AuthGateProps {
  onAuthenticated: (session: AuthSession) => void;
}

const DEMO_ACCOUNTS = [
  { label: 'Org Owner (Acme)', email: 'owner@acme.example' },
  { label: 'Project Manager (Acme)', email: 'pm@acme.example' },
  { label: 'Team Member (Acme)', email: 'member@acme.example' },
  { label: 'Auditor (Read-Only)', email: 'auditor@acme.example' },
];

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [apiStatus, setApiStatus] = useState<'checking' | 'ready' | 'waking'>('checking');

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    const slowTimer = window.setTimeout(() => {
      if (!cancelled) {
        setApiStatus((prev) => (prev === 'checking' ? 'waking' : prev));
      }
    }, 2500);

    fetch(`${getApiBaseUrl()}/health`, { signal: controller.signal })
      .then((res) => {
        if (!cancelled) {
          setApiStatus(res.ok ? 'ready' : 'waking');
        }
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setApiStatus('waking');
        }
      })
      .finally(() => {
        window.clearTimeout(slowTimer);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
      controller.abort();
    };
  }, []);

  const loginForm = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: 'owner@acme.example', password: '' },
  });

  const registerForm = useForm<RegisterForm>({
    resolver: zodResolver(registerSchema),
    defaultValues: { orgName: '', orgSlug: '', fullName: '', email: '', password: '' },
  });

  const handleLogin = async (values: LoginForm) => {
    setServerError(null);
    try {
      const session = await apiRequest<AuthSession>('/api/v1/auth/login', {
        method: 'POST',
        body: values,
      });
      setApiStatus('ready');
      onAuthenticated(session);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setServerError(err.message);
        return;
      }
      setApiStatus('waking');
      setServerError('Backend is waking up from sleep — retrying once automatically...');
      try {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        const session = await apiRequest<AuthSession>('/api/v1/auth/login', {
          method: 'POST',
          body: values,
        });
        setApiStatus('ready');
        setServerError(null);
        onAuthenticated(session);
      } catch (retryErr) {
        setServerError(
          retryErr instanceof ApiClientError
            ? retryErr.message
            : 'WorkSphere API is still starting up (free-tier cold start takes ~20–45s). Please wait a moment and try again.',
        );
      }
    }
  };

  const handleRegister = async (values: RegisterForm) => {
    setServerError(null);
    try {
      const session = await apiRequest<AuthSession>('/api/v1/auth/register', {
        method: 'POST',
        body: values,
      });
      setApiStatus('ready');
      onAuthenticated(session);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setServerError(err.message);
        return;
      }
      setApiStatus('waking');
      setServerError('Backend is waking up from sleep — retrying once automatically...');
      try {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        const session = await apiRequest<AuthSession>('/api/v1/auth/register', {
          method: 'POST',
          body: values,
        });
        setApiStatus('ready');
        setServerError(null);
        onAuthenticated(session);
      } catch (retryErr) {
        setServerError(
          retryErr instanceof ApiClientError
            ? retryErr.message
            : 'WorkSphere API is still starting up (free-tier cold start takes ~20–45s). Please wait a moment and try again.',
        );
      }
    }
  };

  return (
    <main id="main-content" className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-6">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
            WorkSphere SaaS Platform
          </p>
          <h1 id="auth-heading" className="mt-1 text-2xl font-bold text-slate-900">
            {mode === 'login' ? 'Sign in to your workspace' : 'Create an organisation'}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Multi-tenant project management, RBAC governance, and grounded AI assistance.
          </p>
          <div className="mt-3">
            {apiStatus === 'ready' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                Backend ready
              </span>
            ) : apiStatus === 'waking' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" aria-hidden="true" />
                Waking up backend server (free tier ~20–40s)...
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-slate-400" aria-hidden="true" />
                Connecting to backend...
              </span>
            )}
          </div>
        </div>

        <div className="mb-6 flex gap-2 rounded-lg bg-slate-100 p-1" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => {
              setMode('login');
              setServerError(null);
            }}
            className={`flex-1 rounded-md px-3 py-2 text-sm font-medium ${
              mode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            onClick={() => {
              setMode('register');
              setServerError(null);
            }}
            className={`flex-1 rounded-md px-3 py-2 text-sm font-medium ${
              mode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Register Org
          </button>
        </div>

        {serverError && (
          <div role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            {serverError}
          </div>
        )}

        {mode === 'login' ? (
          <form onSubmit={loginForm.handleSubmit(handleLogin)} aria-labelledby="auth-heading" className="space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-sm font-medium text-slate-800">
                Work Email
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="username"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm"
                {...loginForm.register('email')}
              />
              {loginForm.formState.errors.email && (
                <p className="mt-1 text-xs text-red-700">{loginForm.formState.errors.email.message}</p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="login-password" className="block text-sm font-medium text-slate-800">
                  Password
                </label>
                <button
                  type="button"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                  className="text-xs font-medium text-blue-700 hover:underline"
                >
                  {showPassword ? 'Hide password' : 'Show password'}
                </button>
              </div>
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm"
                {...loginForm.register('password')}
              />
              {loginForm.formState.errors.password && (
                <p className="mt-1 text-xs text-red-700">{loginForm.formState.errors.password.message}</p>
              )}
            </div>

            <button
              type="submit"
              disabled={loginForm.formState.isSubmitting}
              className="w-full rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {loginForm.formState.isSubmitting ? 'Signing in...' : 'Sign in'}
            </button>

            <div className="border-t border-slate-200 pt-4">
              <p className="mb-2 text-xs font-medium text-slate-600">
                Seeded Demo Accounts (password: <code>WorkSphereSeed!2026</code>):
              </p>
              <div className="flex flex-wrap gap-2">
                {DEMO_ACCOUNTS.map((acct) => (
                  <button
                    key={acct.email}
                    type="button"
                    onClick={() => {
                      loginForm.setValue('email', acct.email);
                      loginForm.setValue('password', 'WorkSphereSeed!2026');
                    }}
                    className="rounded border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100"
                  >
                    {acct.label}
                  </button>
                ))}
              </div>
            </div>
          </form>
        ) : (
          <form onSubmit={registerForm.handleSubmit(handleRegister)} aria-labelledby="auth-heading" className="space-y-4">
            <div>
              <label htmlFor="reg-org-name" className="block text-sm font-medium text-slate-800">
                Organisation Name
              </label>
              <input
                id="reg-org-name"
                type="text"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm"
                {...registerForm.register('orgName')}
              />
              {registerForm.formState.errors.orgName && (
                <p className="mt-1 text-xs text-red-700">{registerForm.formState.errors.orgName.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="reg-org-slug" className="block text-sm font-medium text-slate-800">
                Organisation Slug
              </label>
              <input
                id="reg-org-slug"
                type="text"
                autoCapitalize="none"
                spellCheck={false}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm"
                {...registerForm.register('orgSlug')}
              />
              {registerForm.formState.errors.orgSlug && (
                <p className="mt-1 text-xs text-red-700">{registerForm.formState.errors.orgSlug.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="reg-full-name" className="block text-sm font-medium text-slate-800">
                Full Name
              </label>
              <input
                id="reg-full-name"
                type="text"
                autoComplete="name"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm"
                {...registerForm.register('fullName')}
              />
              {registerForm.formState.errors.fullName && (
                <p className="mt-1 text-xs text-red-700">{registerForm.formState.errors.fullName.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="reg-email" className="block text-sm font-medium text-slate-800">
                Work Email
              </label>
              <input
                id="reg-email"
                type="email"
                autoComplete="username"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm"
                {...registerForm.register('email')}
              />
              {registerForm.formState.errors.email && (
                <p className="mt-1 text-xs text-red-700">{registerForm.formState.errors.email.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="reg-password" className="block text-sm font-medium text-slate-800">
                Password
              </label>
              <input
                id="reg-password"
                type="password"
                autoComplete="new-password"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm"
                {...registerForm.register('password')}
              />
              {registerForm.formState.errors.password && (
                <p className="mt-1 text-xs text-red-700">{registerForm.formState.errors.password.message}</p>
              )}
            </div>
            <button
              type="submit"
              disabled={registerForm.formState.isSubmitting}
              className="w-full rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {registerForm.formState.isSubmitting ? 'Creating organisation...' : 'Create Organisation'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
