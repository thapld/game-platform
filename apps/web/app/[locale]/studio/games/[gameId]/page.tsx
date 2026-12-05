import { StudioGameDetail } from './detail';

export const metadata = { title: 'Kinetic Studio', robots: { index: false } };

export default async function StudioGameDetailPage({
  params,
}: {
  params: Promise<{ locale: string; gameId: string }>;
}) {
  const { locale, gameId } = await params;
  return <StudioGameDetail gameId={gameId} locale={locale === 'vi' ? 'vi' : 'en'} />;
}
