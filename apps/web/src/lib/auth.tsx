import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, onSessionExpired, refreshSession, setAccessToken } from './api';
import type { FieldAccess, Me, ModuleAction } from './types';

type Status = 'loading' | 'anonymous' | 'authenticated';

interface AuthState {
  status: Status;
  user: Me | null;
  login: (input: { email: string; password: string; totp?: string }) => Promise<void>;
  logout: () => Promise<void>;
  /** UI hints only; the server enforces every permission. */
  can: (module: string, action: ModuleAction) => boolean;
  hasSystem: (permission: string) => boolean;
  fieldAccess: (module: string, field: string) => FieldAccess;
}

const AuthContext = createContext<AuthState | null>(null);

/** Organisation slug for login. One company per deployment today; ?tenant= overrides for testing. */
function tenantSlug(): string {
  return new URLSearchParams(window.location.search).get('tenant') ?? import.meta.env.VITE_TENANT ?? 'default';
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
    const res = await api<{ accessToken: string }>('/auth/login', { method: 'POST', body: { tenant: tenantSlug(), ...input } });
    setAccessToken(res.accessToken);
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
    logout,
    can: (module, action) => !!user?.modules[module]?.[action],
    hasSystem: (permission) => !!user?.systemPermissions.includes(permission),
    fieldAccess: (module, field) => user?.fieldAccess[module]?.[field] ?? 'WRITE',
  }), [status, user, login, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
