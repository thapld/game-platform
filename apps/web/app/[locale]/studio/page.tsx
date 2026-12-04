import { StudioDashboard } from './dashboard';

export const metadata = { title: 'Kinetic Studio', robots: { index: false } };

export default async function StudioPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return <StudioDashboard locale={locale === 'vi' ? 'vi' : 'en'} />;
}
