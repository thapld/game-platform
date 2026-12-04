import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { setRequestLocale } from 'next-intl/server';
import type { Locale } from '../copy';
import type { PlayerProfileData } from './model';
import { ProfileView } from './profile-view';

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  return {
    title: locale === 'vi' ? 'Hồ sơ & Thành tích' : 'Profile & Achievements',
    robots: { index: false, follow: false },
  };
}

export default async function ProfilePage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const cookie = (await headers()).get('cookie') ?? '';
  const api = process.env.API_ORIGIN ?? 'http://localhost:4000';

  let initialProfile: PlayerProfileData | null = null;
  let initialStatus: 'ok' | 'unauthenticated' | 'error' = 'error';

  try {
    const response = await fetch(new URL('/api/player/profile', api), {
      headers: { cookie },
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 401) {
      initialStatus = 'unauthenticated';
    } else if (response.ok) {
      initialProfile = await response.json() as PlayerProfileData;
      initialStatus = 'ok';
    }
  } catch {
    initialStatus = 'error';
  }

  return <ProfileView locale={locale} initialProfile={initialProfile} initialStatus={initialStatus} />;
}
