/**
 * MFA enrollment page.
 *
 * Step 1: POST /mfa/enroll → secret + otpauth URL → render QR + manual key
 * Step 2: user types a TOTP code from their authenticator app → POST /mfa/confirm
 * Step 3: backup codes are shown ONCE; user must check "I saved my codes" to finish
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { useAuth } from '@/lib/auth';
import { apiFetch, type ApiError } from '@/lib/api';
import { Header } from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { MfaCodeInput } from '@/components/MfaCodeInput';
import { AlertCircle, Check, Copy } from 'lucide-react';

type Step = 'qr' | 'verify' | 'backup-codes' | 'done';

interface EnrollmentData {
  secret: string;
  otpauthUrl: string;
}

interface BackupCodesResponse {
  backupCodes: string[];
}

export function MfaEnroll() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { accessToken, refresh, user } = useAuth();

  const [step, setStep] = useState<Step>('qr');
  const [data, setData] = useState<EnrollmentData | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAck, setSavedAck] = useState(false);
  const [copied, setCopied] = useState(false);

  // If user already has MFA enrolled, redirect to home.
  useEffect(() => {
    if (user?.mfaEnrolled) {
      navigate('/', { replace: true });
    }
  }, [user, navigate]);

  useEffect(() => {
    if (step === 'qr' && !data) {
      void startEnrollment();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const startEnrollment = async () => {
    if (!accessToken) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<EnrollmentData>('/api/v1/auth/mfa/enroll', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      setData(res);
    } catch (err) {
      setError((err as ApiError).message || t('auth.errors.unknown'));
    } finally {
      setSubmitting(false);
    }
  };

  const confirmCode = async (fullCode: string) => {
    if (!accessToken) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<BackupCodesResponse>('/api/v1/auth/mfa/confirm', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code: fullCode }),
      });
      setCodes(res.backupCodes);
      setStep('backup-codes');
    } catch (err) {
      setError(t('auth.errors.invalid_totp'));
      setCode('');
    } finally {
      setSubmitting(false);
    }
  };

  const finish = async () => {
    // Refresh the user object so the auth context knows mfaEnrolled = true.
    await refresh();
    navigate('/', { replace: true });
  };

  const copyCodes = async () => {
    await navigator.clipboard.writeText(codes.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="mx-auto max-w-lg px-4 py-10">
        <Card>
          <CardHeader>
            <CardTitle>{t('auth.enroll_title')}</CardTitle>
            <CardDescription>{t('auth.enroll_subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {step === 'qr' && data && (
              <div className="space-y-4 text-center">
                <p className="text-sm text-muted-foreground">{t('auth.enroll_step_1')}</p>
                <div className="inline-block rounded-lg border bg-white p-4">
                  <QRCodeSVG value={data.otpauthUrl} size={200} level="M" />
                </div>
                <div className="rounded-md border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">{t('auth.manual_key')}</p>
                  <code className="select-all break-all font-mono text-sm">{data.secret}</code>
                </div>
                <Button onClick={() => setStep('verify')} className="w-full">
                  {t('common.continue')}
                </Button>
              </div>
            )}

            {step === 'verify' && (
              <div className="space-y-4">
                <p className="text-center text-sm text-muted-foreground">{t('auth.enroll_step_2')}</p>
                <MfaCodeInput
                  value={code}
                  onChange={setCode}
                  onComplete={confirmCode}
                  disabled={submitting}
                />
                <Button variant="ghost" className="w-full" onClick={() => setStep('qr')}>
                  {t('common.back')}
                </Button>
              </div>
            )}

            {step === 'backup-codes' && (
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold">{t('auth.backup_codes_title')}</h3>
                  <p className="text-sm text-muted-foreground">{t('auth.backup_codes_subtitle')}</p>
                </div>
                <div className="rounded-md border bg-muted/30 p-4">
                  <div className="grid grid-cols-2 gap-2 font-mono text-sm">
                    {codes.map((c) => (
                      <div key={c} className="rounded border bg-background px-3 py-1.5 text-center">
                        {c}
                      </div>
                    ))}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3 w-full"
                    onClick={copyCodes}
                  >
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    {copied ? t('common.copied') : t('common.copy')}
                  </Button>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={savedAck}
                    onChange={(e) => setSavedAck(e.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  <span>{t('auth.i_saved_my_codes')}</span>
                </label>
                <Button onClick={finish} disabled={!savedAck} className="w-full">
                  {t('common.continue')}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
