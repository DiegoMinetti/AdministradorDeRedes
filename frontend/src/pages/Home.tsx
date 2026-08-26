import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '@/lib/api';
import { Header } from '@/components/layout/Header';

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

  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => apiFetch<HealthResponse>('/api/health'),
    refetchInterval: 10_000,
    retry: 1,
  });

  const ready = useQuery({
    queryKey: ['ready'],
    queryFn: () => apiFetch<ReadyResponse>('/api/ready'),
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
        <p className="mt-2 text-muted-foreground">{t('app.tagline')}</p>

        <section className="mt-8 rounded-lg border bg-card p-6 shadow-sm">
          <h2 className="text-lg font-semibold">{t('home.phase0_ready')}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{t('home.phase0_description')}</p>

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

        <section className="mt-6 rounded-lg border bg-muted/30 p-6">
          <h3 className="text-sm font-semibold">{t('auth.login_placeholder')}</h3>
        </section>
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
