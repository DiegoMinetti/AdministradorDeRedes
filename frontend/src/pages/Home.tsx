import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { apiFetch } from '@/lib/api';
import { Header } from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';

interface HealthResponse {
  status: 'ok';
  service: string;
  timestamp: string;
}

interface ReadyResponse {
  status: 'ready' | 'not_ready';
  checks: Record<string, { ok: boolean; error?: string }>;
  timestamp: string;
}

export function Home() {
  const { t } = useTranslation();
  const { user, logout, hasPermission } = useAuth();

  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => apiFetch<HealthResponse>('/health'),
    refetchInterval: 10_000,
    retry: 1,
  });

  const ready = useQuery({
    queryKey: ['ready'],
    queryFn: () => apiFetch<ReadyResponse>('/ready'),
    refetchInterval: 10_000,
    retry: 1,
  });

  const backendOk = health.data?.status === 'ok';
  const dbOk = ready.data?.checks?.postgres?.ok === true;
  const redisOk = ready.data?.checks?.redis?.ok === true;

  return (
    <div className="min-h-screen bg-background">
      <Header />

      <main className="mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-3xl font-semibold tracking-tight">{t('home.welcome')} 👋</h1>
        {user && (
          <p className="mt-2 text-sm text-muted-foreground">
            {t('home.signed_in_as')}{' '}
            <span className="font-medium text-foreground">{user.email}</span>
            {user.mfaEnrolled ? (
              <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">
                2FA ✓
              </span>
            ) : (
              <Link
                to="/mfa/enroll"
                className="ml-2 inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-700 hover:bg-amber-100"
              >
                2FA: setup →
              </Link>
            )}
          </p>
        )}

        <section className="mt-8 rounded-lg border bg-card p-6 shadow-sm">
          <h2 className="text-lg font-semibold">Phase 0 + 1 ✓</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Identity, RBAC, 2FA, and the rest of the infrastructure are all running.
          </p>

          <div className="mt-6 space-y-3">
            <h3 className="text-sm font-medium text-muted-foreground">{t('home.stack_running')}</h3>

            <ServiceRow
              label="Backend"
              ok={backendOk}
              loading={health.isLoading}
              okLabel={t('home.backend_ok')}
              failLabel={t('home.backend_down')}
            />
            <ServiceRow
              label="PostgreSQL"
              ok={dbOk}
              loading={ready.isLoading}
              okLabel={t('home.db_ok')}
              failLabel={t('home.db_down')}
              error={ready.data?.checks?.postgres?.error}
            />
            <ServiceRow
              label="Redis"
              ok={redisOk}
              loading={ready.isLoading}
              okLabel={t('home.db_ok')}
              failLabel={t('home.db_down')}
              error={ready.data?.checks?.redis?.error}
            />
          </div>
        </section>

        <section className="mt-6 flex items-center justify-between rounded-lg border bg-muted/30 p-4">
          <div className="text-sm">
            <p className="font-medium">{t('nav.profile')}</p>
            <p className="text-xs text-muted-foreground">
              {Array.isArray(user?.permissions) ? user.permissions.length : 0} {t('profile.permissions').toLowerCase()}
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" asChild>
              <Link to="/accounts">{t('nav.accounts')}</Link>
            </Button>
            <Button variant="ghost" asChild>
              <Link to="/profile">{t('common.edit')}</Link>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                void logout();
              }}
            >
              {t('home.logout')}
            </Button>
          </div>
        </section>

        {hasPermission('settings:manage') && (
          <p className="mt-3 text-xs text-muted-foreground">
            {t('home.go_to_settings')}: <Link to="/settings" className="underline">/settings</Link>
          </p>
        )}
      </main>
    </div>
  );
}

function ServiceRow({
  label,
  ok,
  loading,
  okLabel,
  failLabel,
  error,
}: {
  label: string;
  ok: boolean;
  loading: boolean;
  okLabel: string;
  failLabel: string;
  error?: string;
}) {
  return (
    <div className="flex items-center justify-between rounded-md border bg-background px-4 py-2.5">
      <div className="flex items-center gap-3">
        <span
          className={`h-2.5 w-2.5 rounded-full ${
            loading ? 'bg-muted-foreground/40' : ok ? 'bg-emerald-500' : 'bg-red-500'
          }`}
        />
        <span className="text-sm font-medium">{label}</span>
      </div>
      <div className="text-right text-xs">
        <div className={ok ? 'text-emerald-600' : 'text-red-600'}>
          {loading ? '…' : ok ? okLabel : failLabel}
        </div>
        {error && !ok && <div className="text-muted-foreground">{error}</div>}
      </div>
    </div>
  );
}
