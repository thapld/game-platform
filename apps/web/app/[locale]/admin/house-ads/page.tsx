import { Curation } from '../curation';

export const metadata = { robots: { index: false, follow: false } };

export default async function Page({ params }: { params: Promise<{ locale: 'en' | 'vi' }> }) {
  const { locale } = await params;
  return <Curation mode="house-ads" locale={locale} />;
}
