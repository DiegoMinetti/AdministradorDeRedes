/**
 * Login page.
 *
 * - Step 1: email + password
 * - Step 2 (if MFA enrolled): 6-digit TOTP code
 * - On success, navigate to the route they came from (or /).
 */
import { useState } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import { Header } from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { MfaCodeInput } from '@/components/MfaCodeInput';
import { AlertCircle } from 'lucide-react';
import type { ApiError } from '@/lib/api';

function translateError(err: unknown, t: (k: string) => string): string {
  if (!err) return t('auth.errors.unknown');
  const e = err as ApiError & { body?: { error?: string } };
  if (e.status === 0) return t('auth.errors.network');
  switch (e.body?.error) {
    case 'invalid_credentials':
      return t('auth.errors.invalid_credentials');
    case 'user_locked':
      return t('auth.errors.user_locked');
    case 'invalid_totp':
      return t('auth.errors.invalid_totp');
    case 'user_disabled':
      return t('auth.errors.user_disabled');
    default:
      return t('auth.errors.unknown');
  }
}

export function Login() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { login, loginMfa } = useAuth();

  const [step, setStep] = useState<'password' | 'mfa'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const from = (location.state as { from?: { pathname: string } } | null)?.from?.pathname || '/';

  const onSubmitPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await login(email, password);
      if (res.mfaRequired && res.mfaToken) {
        setMfaToken(res.mfaToken);
        setStep('mfa');
      } else {
        navigate(from, { replace: true });
      }
    } catch (err) {
      setError(translateError(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  const onSubmitMfa = async (fullCode: string) => {
    if (!mfaToken || !fullCode) return;
    setError(null);
    setSubmitting(true);
    try {
      await loginMfa(mfaToken, fullCode);
      navigate(from, { replace: true });
    } catch (err) {
      setError(translateError(err, t));
      setCode('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="mx-auto max-w-md px-4 py-12">
        <Card>
          <CardHeader>
            <CardTitle>
              {step === 'password' ? t('auth.login_title') : t('auth.mfa_step_title')}
            </CardTitle>
            <CardDescription>
              {step === 'password' ? t('auth.login_subtitle') : t('auth.mfa_step_subtitle')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {error && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {step === 'password' ? (
              <form onSubmit={onSubmitPassword} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="email">{t('auth.email')}</Label>
                  <Input
                    id="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={submitting}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="password">{t('auth.password')}</Label>
                  <Input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={submitting}
                  />
                </div>
                <Button type="submit" disabled={submitting} className="w-full">
                  {submitting ? t('common.loading') : t('auth.sign_in')}
                </Button>
              </form>
            ) : (
              <div className="space-y-6">
                <MfaCodeInput
                  value={code}
                  onChange={setCode}
                  onComplete={onSubmitMfa}
                  disabled={submitting}
                />
                <p className="text-center text-xs text-muted-foreground" dir={i18n.dir()}>
                  {t('auth.mfa_use_backup_code')}{' '}
                  <Link to="/login" className="underline" onClick={() => setStep('password')}>
                    {t('common.back')}
                  </Link>
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
