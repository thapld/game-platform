import { Suspense } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { AuthScreen } from '../auth-screen';

export const metadata = { robots: { index: false, follow: false } };

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <Suspense><AuthScreen mode="forgot-password" locale={locale} brand={process.env.PORTAL_NAME ?? 'Kinetic Play'} /></Suspense>;
}
