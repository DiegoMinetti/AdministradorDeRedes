import { useTranslation } from 'react-i18next';
import { supportedLanguages, languageLabels, type SupportedLanguage } from '@/i18n';
import { Button } from './ui/button';
import { Languages } from 'lucide-react';

export function LanguageSwitcher() {
  const { i18n } = useTranslation();
  const current = (i18n.resolvedLanguage ?? 'es') as SupportedLanguage;

  const next: SupportedLanguage = current === 'es' ? 'en' : 'es';

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => {
        void i18n.changeLanguage(next);
      }}
      aria-label="Switch language"
    >
      <Languages className="h-4 w-4" />
      {languageLabels[current]}
      <span className="text-muted-foreground">→ {languageLabels[next]}</span>
    </Button>
  );
}

export { supportedLanguages, languageLabels };
