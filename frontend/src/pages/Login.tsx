import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Header } from '@/components/layout/Header';

export function Login() {
  const { t } = useTranslation();

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="mx-auto max-w-md px-4 py-16">
        <div className="rounded-lg border bg-card p-8 shadow-sm">
          <h1 className="text-2xl font-semibold">{t('auth.login')}</h1>
          <p className="mt-3 text-sm text-muted-foreground">{t('auth.login_placeholder')}</p>

          <div className="mt-6 space-y-3">
            <label className="block text-sm">
              <span className="text-muted-foreground">{t('auth.email')}</span>
              <input
                type="email"
                disabled
                placeholder="tu@correo.com"
                className="mt-1 w-full rounded-md border bg-muted/30 px-3 py-2 text-sm disabled:opacity-50"
              />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">{t('auth.password')}</span>
              <input
                type="password"
                disabled
                placeholder="••••••••"
                className="mt-1 w-full rounded-md border bg-muted/30 px-3 py-2 text-sm disabled:opacity-50"
              />
            </label>
          </div>

          <Link
            to="/"
            className="mt-6 inline-block text-sm text-muted-foreground hover:text-foreground"
          >
            ← {t('nav.home')}
          </Link>
        </div>
      </main>
    </div>
  );
}
