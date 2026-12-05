import { StudioUploadWizard } from './wizard';

export const metadata = { title: 'Kinetic Studio', robots: { index: false } };

export default async function StudioUploadWizardPage({
  params,
}: {
  params: Promise<{ locale: string; gameId: string }>;
}) {
  const { locale, gameId } = await params;
  return <StudioUploadWizard gameId={gameId} locale={locale === 'vi' ? 'vi' : 'en'} />;
}
