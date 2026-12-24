import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, onSessionExpired, refreshSession, setAccessToken } from './api';
import type { FieldAccess, Me, ModuleAction } from './types';

type Status = 'loading' | 'anonymous' | 'authenticated';

interface AuthState {
  status: Status;
  user: Me | null;
  /** Email and password; tenant only when the person picked a workspace after CHOOSE_WORKSPACE. */
  login: (input: { email: string; password: string; totp?: string; tenant?: string }) => Promise<void>;
  /** Start a session from an access token the server just issued (sign-up, OAuth workspace choice). */
  acceptToken: (accessToken: string) => Promise<void>;
  /** Re-read /auth/me, e.g. after verifying the email. */
  reload: () => Promise<void>;
  logout: () => Promise<void>;
  /** UI hints only; the server enforces every permission. */
  can: (module: string, action: ModuleAction) => boolean;
  hasSystem: (permission: string) => boolean;
  /** Whether a button shows: Settings → Buttons can turn one off for everyone or some profiles (new, edit, convertToInvoice, ...). */
  shows: (module: string, button: string) => boolean;
  /** Permission to create and the New button on: for New links outside the module's own pages. */
  canNew: (module: string) => boolean;
  fieldAccess: (module: string, field: string) => FieldAccess;
}

const AuthContext = createContext<AuthState | null>(null);

/** ?tenant= on the login URL pins the workspace (links from workspace emails). */
function tenantFromUrl(): string | undefined {
  return new URLSearchParams(window.location.search).get('tenant') ?? undefined;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<Me | null>(null);
  const queryClient = useQueryClient();

  const loadMe = useCallback(async () => {
    const me = await api<Me>('/auth/me');
    setUser(me);
    setStatus('authenticated');
  }, []);

  const signOutLocally = useCallback(() => {
    setAccessToken(null);
    setUser(null);
    setStatus('anonymous');
    queryClient.clear();
  }, [queryClient]);

  // Restore the session from the refresh cookie on first load.
  useEffect(() => {
    onSessionExpired(signOutLocally);
    let cancelled = false;
    (async () => {
      const ok = await refreshSession();
      if (cancelled) return;
      if (!ok) return setStatus('anonymous');
      try {
        await loadMe();
      } catch {
        if (!cancelled) setStatus('anonymous');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadMe, signOutLocally]);

  const login = useCallback<AuthState['login']>(async (input) => {
    const res = await api<{ accessToken: string }>('/auth/login', { method: 'POST', body: { ...(tenantFromUrl() ? { tenant: tenantFromUrl() } : {}), ...input } });
    setAccessToken(res.accessToken);
    await loadMe();
  }, [loadMe]);

  const acceptToken = useCallback(async (token: string) => {
    setAccessToken(token);
    await loadMe();
  }, [loadMe]);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      signOutLocally();
    }
  }, [signOutLocally]);

  const value = useMemo<AuthState>(() => ({
    status,
    user,
    login,
    acceptToken,
    reload: loadMe,
    logout,
    can: (module, action) => !!user?.modules[module]?.[action],
    hasSystem: (permission) => !!user?.systemPermissions.includes(permission),
    shows: (module, button) => !user?.buttonsOff?.includes(`${module}:${button}`),
    canNew: (module) => !!user?.modules[module]?.create && !user?.buttonsOff?.includes(`${module}:new`),
    fieldAccess: (module, field) => user?.fieldAccess[module]?.[field] ?? 'WRITE',
  }), [status, user, login, acceptToken, loadMe, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
