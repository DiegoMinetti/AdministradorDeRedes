/**
 * Auth context.
 *
 * - Access token is held in memory only (NOT localStorage) to limit
 *   XSS exposure. It's lost on page refresh; we silently call /refresh
 *   on app boot to re-establish the session.
 * - Refresh token is in an httpOnly cookie set by the backend; the
 *   browser sends it automatically with `credentials: 'include'`.
 * - On 401, the API client transparently calls /refresh and retries
 *   the original request. If /refresh fails, the user is logged out
 *   and redirected to /login.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { apiFetch } from './api';

export interface User {
  id: string;
  email: string;
  displayName: string;
  mfaEnrolled: boolean;
  permissions: string[];
}

interface AuthContextValue {
  user: User | null;
  accessToken: string | null;
  status: 'loading' | 'authenticated' | 'unauthenticated';
  error: string | null;

  login: (email: string, password: string) => Promise<{ mfaRequired: boolean; mfaToken?: string }>;
  loginMfa: (mfaToken: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<boolean>;
  hasPermission: (scope: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'authenticated' | 'unauthenticated'>('loading');
  const [error, setError] = useState<string | null>(null);

  // Single-flight refresh: if multiple requests get 401 at once, only
  // one /refresh is in flight. The others wait for it.
  const refreshingRef = useRef<Promise<boolean> | null>(null);

  const setSession = useCallback((token: string, u: User) => {
    setAccessToken(token);
    setUser(u);
    setStatus('authenticated');
    setError(null);
  }, []);

  const clearSession = useCallback(() => {
    setAccessToken(null);
    setUser(null);
    setStatus('unauthenticated');
  }, []);

  const loadMe = useCallback(async (token: string) => {
    return apiFetch<{
      id: string;
      email: string;
      displayName: string;
      mfaEnrolled: boolean;
      permissions: string[];
    }>('/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
  }, []);

  // Public API --------------------------------------------------------

  const login: AuthContextValue['login'] = useCallback(async (email, password) => {
    setError(null);
    const res = await apiFetch<
      | { mfaRequired: true; mfaToken: string }
      | { mfaRequired: false; accessToken: string; expiresIn: number; user: User }
    >('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (res.mfaRequired) {
      return { mfaRequired: true, mfaToken: res.mfaToken };
    }
    setSession(res.accessToken, res.user);
    return { mfaRequired: false };
  }, [setSession]);

  const loginMfa: AuthContextValue['loginMfa'] = useCallback(async (mfaToken, code) => {
    setError(null);
    const res = await apiFetch<{
      accessToken: string;
      expiresIn: number;
      user: User;
    }>('/api/v1/auth/login/mfa', {
      method: 'POST',
      body: JSON.stringify({ mfaToken, code }),
    });
    setSession(res.accessToken, res.user);
  }, [setSession]);

  const logout: AuthContextValue['logout'] = useCallback(async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // best-effort
    }
    clearSession();
  }, [clearSession]);

  const refresh: AuthContextValue['refresh'] = useCallback(async () => {
    if (refreshingRef.current) return refreshingRef.current;

    const p = (async (): Promise<boolean> => {
      try {
        const res = await apiFetch<{ accessToken: string; expiresIn: number }>(
          '/api/v1/auth/refresh',
          { method: 'POST' },
        );
        // Re-fetch /me to get the user
        const me = await loadMe(res.accessToken);
        setSession(res.accessToken, { ...me, mfaEnrolled: me.mfaEnrolled });
        return true;
      } catch {
        clearSession();
        return false;
      } finally {
        refreshingRef.current = null;
      }
    })();
    refreshingRef.current = p;
    return p;
  }, [loadMe, setSession, clearSession]);

  const hasPermission = useCallback(
    (scope: string) => Array.isArray(user?.permissions) && user.permissions.includes(scope),
    [user],
  );

  // Boot: try to refresh silently so the user doesn't get logged out
  // on page refresh.
  useEffect(() => {
    refresh().finally(() => {
      if (status === 'loading') setStatus(user ? 'authenticated' : 'unauthenticated');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Global 401 retry: monkey-patch apiFetch via a fetch wrapper.
  // We re-export apiFetch below as a higher-level version.
  useEffect(() => {
    const originalFetch = window.fetch.bind(window);
    let isRefreshing = false;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : (input as Request).url;
      const isAuthEndpoint =
        url.includes('/api/v1/auth/login') ||
        url.includes('/api/v1/auth/login/mfa') ||
        url.includes('/api/v1/auth/refresh') ||
        url.includes('/api/v1/auth/logout');

      let res = await originalFetch(input, init);
      if (res.status !== 401 || isAuthEndpoint) return res;

      if (!isRefreshing) {
        isRefreshing = true;
        const ok = await refresh();
        isRefreshing = false;
        if (!ok) return res;
      } else {
        // Another caller is refreshing; wait briefly then retry once
        await new Promise((r) => setTimeout(r, 100));
      }

      // Retry the original request with the new token
      const headers = new Headers(init?.headers);
      const newToken = (window as { __adr_token?: string }).__adr_token;
      if (newToken) headers.set('Authorization', `Bearer ${newToken}`);
      res = await originalFetch(input, { ...init, headers });
      return res;
    };
    return () => {
      window.fetch = originalFetch;
    };
  }, [refresh]);

  // Expose current token to the global fetch wrapper (so retries pick it up)
  useEffect(() => {
    (window as { __adr_token?: string }).__adr_token = accessToken ?? undefined;
  }, [accessToken]);

  const value = useMemo<AuthContextValue>(
    () => ({ user, accessToken, status, error, login, loginMfa, logout, refresh, hasPermission }),
    [user, accessToken, status, error, login, loginMfa, logout, refresh, hasPermission],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
