import '@fontsource/chivo/700.css';
import '@fontsource/outfit/400.css';
import '@fontsource/outfit/600.css';
import '../globals.css';

import type { Metadata } from 'next';
import Script from 'next/script';
import { setRequestLocale } from 'next-intl/server';
import { PortalShell } from './(portal)/shell';
import { notFound } from 'next/navigation';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { routing } from '../../i18n/routing';

const portalName = process.env.PORTAL_NAME ?? 'Kinetic Play';

export const metadata: Metadata = {
  title: portalName,
  icons: {
    icon: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"%3E%3Crect width="32" height="32" rx="8" fill="%23003626"/%3E%3Cpath d="M8 16h8m-4-4v8m8-5h1m3 3h1" stroke="white" stroke-width="2" stroke-linecap="round"/%3E%3C/svg%3E',
  },
};

const restoreTheme = "document.documentElement.classList.toggle('dark', /(?:^|;\\s*)gp-theme=dark(?:;|$)/.test(document.cookie));";

export default async function LocaleLayout({ children, params }: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  return (
    <html lang={locale} suppressHydrationWarning>
      <body className="min-h-screen bg-light-surface font-body text-light-on-surface antialiased dark:bg-dark-surface dark:text-dark-on-surface">
        <Script id="restore-theme" strategy="beforeInteractive">{restoreTheme}</Script>
        <NextIntlClientProvider>
          <PortalShell locale={locale} brand={portalName}>{children}</PortalShell>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
