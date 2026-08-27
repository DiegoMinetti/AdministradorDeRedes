/**
 * Accounts page — list of connected Instagram accounts.
 *
 * For now: list, connect, disconnect, refresh token. Posting/commenting
 * come in later phases.
 */
import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { apiFetch, type ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Header } from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertCircle, ExternalLink, RefreshCw, Unlink } from 'lucide-react';

interface ConnectedAccount {
  id: string;
  platform: 'instagram' | 'tiktok' | 'x';
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  status: 'pending' | 'active' | 'needs_reauth' | 'disabled';
  tokenExpiresAt: string;
  lastSyncedAt: string | null;
  createdAt: string;
}

interface AccountsResponse {
  accounts: ConnectedAccount[];
}

function daysUntil(iso: string): number {
  const diff = new Date(iso).getTime() - Date.now();
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

function statusKey(s: ConnectedAccount['status']): 'status_active' | 'status_needs_reauth' | 'status_pending' | 'status_disabled' {
  return `status_${s}` as const;
}

function statusColor(s: ConnectedAccount['status']): string {
  switch (s) {
    case 'active':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'needs_reauth':
      return 'border-red-200 bg-red-50 text-red-700';
    case 'pending':
      return 'border-amber-200 bg-amber-50 text-amber-700';
    default:
      return 'border-border bg-muted text-muted-foreground';
  }
}

function translateError(err: unknown, t: (k: string) => string): string {
  const e = err as ApiError & { body?: { error?: string } };
  switch (e.body?.error) {
    case 'meta_not_configured':
      return t('accounts.errors.meta_not_configured');
    case 'oauth_denied':
      return t('accounts.errors.callback_denied');
    case 'invalid_state':
    case 'invalid_callback':
      return t('accounts.errors.callback_invalid');
    case 'refresh_failed':
      return t('accounts.errors.refresh_failed');
    default:
      return t('accounts.errors.load_failed');
  }
}

export function Accounts() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { accessToken, status: authStatus } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const { data, isLoading, error: queryError } = useQuery<AccountsResponse>({
    queryKey: ['accounts'],
    queryFn: () => apiFetch<AccountsResponse>('/api/v1/accounts'),
    enabled: authStatus === 'authenticated' && !!accessToken,
    refetchInterval: 30_000,
    retry: 1,
  });

  const disconnect = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/accounts/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['accounts'] }),
  });

  const refreshToken = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ expiresAt: string }>(`/api/v1/accounts/${id}/refresh`, { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['accounts'] }),
  });

  // Listen for messages from the OAuth popup (when Meta redirects back).
  // The callback page (if served as a popup) closes and posts a message.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.data?.type === 'oauth:instagram:success' || e.data?.type === 'oauth:instagram:error') {
        queryClient.invalidateQueries({ queryKey: ['accounts'] });
        if (e.data.type === 'oauth:instagram:error') {
          setError(e.data.message || t('accounts.errors.load_failed'));
        }
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [queryClient, t]);

  const connect = async () => {
    if (!accessToken) {
      setError(t('auth.errors.network'));
      return;
    }
    setError(null);
    setConnecting(true);
    try {
      const { url } = await apiFetch<{ url: string; state: string }>(
        '/api/v1/oauth/instagram/start',
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      // Open in a popup so the user comes back to the same tab when done.
      const popup = window.open(url, 'instagram-oauth', 'width=600,height=700');
      if (!popup) {
        // Popup blocked — fall back to same-tab navigation.
        window.location.href = url;
      }
    } catch (err) {
      setError(translateError(err, t));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-10">
        <Link to="/" className="text-sm text-muted-foreground hover:text-foreground">
          ← {t('nav.home')}
        </Link>

        <Card>
          <CardHeader>
            <div className="flex items-start justify-between">
              <div>
                <CardTitle>{t('accounts.title')}</CardTitle>
                <CardDescription>{t('accounts.subtitle')}</CardDescription>
              </div>
              <Button onClick={connect} disabled={connecting || !accessToken}>
                <ExternalLink className="h-4 w-4" />
                {connecting ? t('accounts.connecting') : t('accounts.connect_instagram')}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">{t('accounts.instagram_only')}</p>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {isLoading && (
              <p className="py-8 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
            )}

            {queryError && (
              <p className="text-sm text-red-600">{translateError(queryError, t)}</p>
            )}

            {data && data.accounts.length === 0 && !isLoading && (
              <div className="rounded-md border border-dashed py-10 text-center">
                <p className="text-sm font-medium">{t('accounts.no_accounts')}</p>
                <p className="mt-1 text-xs text-muted-foreground">{t('accounts.no_accounts_help')}</p>
              </div>
            )}

            {data && data.accounts.length > 0 && (
              <div className="space-y-2">
                {data.accounts.map((acc) => {
                  const days = daysUntil(acc.tokenExpiresAt);
                  const expiry =
                    days < 0
                      ? t('accounts.expires_today')
                      : days === 0
                        ? t('accounts.expires_today')
                        : days < 7
                          ? t('accounts.expires_soon')
                          : t('accounts.expires_in_days', { days });
                  return (
                    <div
                      key={acc.id}
                      className="flex items-center justify-between rounded-md border p-4"
                    >
                      <div className="flex items-center gap-3">
                        {acc.avatarUrl ? (
                          <img
                            src={acc.avatarUrl}
                            alt=""
                            className="h-10 w-10 rounded-full object-cover"
                          />
                        ) : (
                          <div className="grid h-10 w-10 place-items-center rounded-full bg-muted text-sm font-medium">
                            @{acc.handle.charAt(0).toUpperCase()}
                          </div>
                        )}
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="font-medium">@{acc.handle}</p>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-xs ${statusColor(acc.status)}`}
                            >
                              {t(statusKey(acc.status))}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {acc.displayName ? `${acc.displayName} · ` : ''}
                            {expiry} · {new Date(acc.createdAt).toLocaleDateString()}
                          </p>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={refreshToken.isPending}
                          onClick={() => refreshToken.mutate(acc.id)}
                        >
                          <RefreshCw className="h-4 w-4" />
                          {t('accounts.refresh_token')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={disconnect.isPending}
                          onClick={() => {
                            if (window.confirm(t('accounts.disconnect_confirm'))) {
                              disconnect.mutate(acc.id);
                            }
                          }}
                        >
                          <Unlink className="h-4 w-4" />
                          {t('accounts.disconnect')}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
