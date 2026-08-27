import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { apiFetch, type ApiError } from '@/lib/api';
import { Header } from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertCircle, Check } from 'lucide-react';

export function Profile() {
  const { t } = useTranslation();
  const { user, accessToken, logout } = useAuth();

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const onChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (next.length < 12) {
      setMsg({ kind: 'error', text: t('auth.errors.unknown') });
      return;
    }
    if (!accessToken) return;
    setSubmitting(true);
    try {
      await apiFetch('/api/v1/auth/password/change', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      setMsg({ kind: 'success', text: 'OK' });
      setCurrent('');
      setNext('');
      // Backend revoked all sessions; logout locally too
      void logout();
    } catch (err) {
      const e = err as ApiError & { body?: { error?: string } };
      setMsg({
        kind: 'error',
        text: e.body?.error === 'invalid_current_password' ? t('auth.errors.invalid_credentials') : t('auth.errors.unknown'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="mx-auto max-w-2xl space-y-6 px-4 py-10">
        <Link to="/" className="text-sm text-muted-foreground hover:text-foreground">
          ← {t('nav.home')}
        </Link>

        <Card>
          <CardHeader>
            <CardTitle>{t('profile.title')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <Row label={t('profile.email')} value={user?.email ?? '—'} />
            <Row label={t('profile.name')} value={user?.displayName ?? '—'} />
            <Row label={t('profile.status')} value={t('profile.active')} />
            <Row
              label={t('profile.mfa_status')}
              value={user?.mfaEnrolled ? t('profile.mfa_enabled') : t('profile.mfa_disabled')}
            />
            {!user?.mfaEnrolled && (
              <Link to="/mfa/enroll" className="inline-block text-sm text-primary underline">
                {t('auth.enroll_title')} →
              </Link>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('profile.permissions')}</CardTitle>
            <CardDescription>{Array.isArray(user?.permissions) ? user.permissions.length : 0} scopes</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-2">
              {(user?.permissions ?? []).map((p) => (
                <span
                  key={p}
                  className="rounded-md border bg-muted/40 px-2 py-1 font-mono text-xs"
                >
                  {p}
                </span>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('profile.change_password')}</CardTitle>
            <CardDescription>
              {t('auth.errors.unknown').startsWith('A') ? 'After changing, all sessions are revoked.' : 'Tras cambiarla, todas las sesiones se invalidan.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {msg && (
              <div
                role="alert"
                className={`mb-4 flex items-start gap-2 rounded-md border p-3 text-sm ${
                  msg.kind === 'error'
                    ? 'border-red-200 bg-red-50 text-red-700'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                }`}
              >
                {msg.kind === 'error' ? (
                  <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                ) : (
                  <Check className="mt-0.5 h-4 w-4 flex-shrink-0" />
                )}
                <span>{msg.text}</span>
              </div>
            )}
            <form onSubmit={onChangePassword} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="current">{t('profile.current_password')}</Label>
                <Input
                  id="current"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="next">{t('profile.new_password')}</Label>
                <Input
                  id="next"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                  disabled={submitting}
                />
                <p className="text-xs text-muted-foreground">{t('profile.new_password_help')}</p>
              </div>
              <Button type="submit" disabled={submitting}>
                {t('common.save')}
              </Button>
            </form>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between border-b pb-2 last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium">{value}</span>
    </div>
  );
}
