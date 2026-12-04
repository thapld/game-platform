'use client';

import { Moon, Sun } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { Link, usePathname } from '../../i18n/navigation';

function subscribe(callback: () => void) {
  window.addEventListener('gp-theme', callback);
  return () => window.removeEventListener('gp-theme', callback);
}

function readTheme() {
  return document.documentElement.classList.contains('dark');
}

export function ShellControls() {
  const locale = useLocale();
  const t = useTranslations('Shell');
  const pathname = usePathname();
  const params = useSearchParams();
  const dark = useSyncExternalStore(subscribe, readTheme, () => false);
  const otherLocale = locale === 'en' ? 'vi' : 'en';
  const languageName = otherLocale === 'vi' ? 'Tiếng Việt' : 'English';

  function toggleTheme() {
    const next = !dark;
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `gp-theme=${next ? 'dark' : 'light'}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
    document.documentElement.classList.toggle('dark', next);
    window.dispatchEvent(new Event('gp-theme'));
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      <div className="flex items-center rounded-full bg-light-surface-container-lowest p-1 shadow-sm dark:bg-dark-surface-container">
        <span className="order-none rounded-full bg-light-primary px-2 py-0.5 text-label-sm text-white dark:bg-dark-primary dark:text-dark-on-primary">{locale.toUpperCase()}</span>
        <Link href={{ pathname, query: Object.fromEntries(params) }} locale={otherLocale} lang={otherLocale} hrefLang={otherLocale} aria-label={languageName} className="rounded-full px-2 py-0.5 text-label-sm">
          {otherLocale.toUpperCase()}
        </Link>
      </div>
      <button type="button" aria-label={t('darkMode')} aria-pressed={dark} onClick={toggleTheme} className="grid size-8 place-items-center rounded-full lg:size-9 bg-light-surface-container-lowest shadow-sm dark:bg-dark-surface-container">
        {dark ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
      </button>
    </div>
  );
}
