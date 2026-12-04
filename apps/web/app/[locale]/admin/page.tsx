import { ShieldCheck } from 'lucide-react';
import { headers } from 'next/headers';
import { Suspense } from 'react';
import { Link } from '../../../i18n/navigation';
import { ShellControls } from '../shell-controls';
import { ReviewDesk } from './review-desk';
import type { QueueBuild, StudioApplication } from './model';

export const metadata = { robots: { index: false, follow: false } };

export default async function AdminPage({ params }: { params: Promise<{ locale: 'en' | 'vi' }> }) {
  const { locale } = await params;
  const vi = locale === 'vi';
  const cookie = (await headers()).get('cookie') ?? '';
  const api = process.env.API_ORIGIN ?? 'http://localhost:4000';
  const query = (path: string) => fetch(new URL('/api/qa/' + path, api), {
    headers: { cookie }, cache: 'no-store', signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  const sessionReq = fetch(new URL('/api/player-auth/session', api), {
    headers: { cookie }, cache: 'no-store', signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  const [queue, applications, sessionRes] = await Promise.all([query('builds'), query('studios'), sessionReq]);
  const sessionData = sessionRes?.ok ? await sessionRes.json().catch(() => null) as { user?: { role?: string } | null } | null : null;
  const isAdmin = sessionData?.user?.role === 'admin';

  return (
    <div className="min-h-dvh bg-light-surface dark:bg-dark-surface">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 bg-light-surface-container-lowest px-4 py-3.5 shadow-sm dark:bg-dark-surface-container-lowest sm:px-gutter-lg">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary">
            <ShieldCheck size={21} aria-hidden />
          </span>
          <div className="grid">
            <strong className="font-headline text-title-md leading-tight">{process.env.PORTAL_NAME ?? 'Kinetic Play'} QA</strong>
            <span className="hidden text-label-sm text-light-on-surface-variant sm:block dark:text-dark-on-surface-variant">
              {vi ? 'Kiểm duyệt bản dựng HTML5' : 'HTML5 build review'}
            </span>
          </div>
        </div>
        <Suspense><ShellControls /></Suspense>
      </header>
      {queue?.ok && applications?.ok && (
        <nav className="mx-auto flex max-w-[1360px] flex-wrap gap-4 px-gutter-md pt-4 text-label-md underline sm:px-gutter-lg"
          aria-label={vi ? 'Quản trị danh mục' : 'Catalog administration'}>
          <Link href="/admin/reports">{vi ? 'Báo cáo lỗi' : 'Game reports'}</Link>
          {isAdmin && <>
            <Link href="/admin/featured">{vi ? 'Trò chơi nổi bật' : 'Featured games'}</Link>
            <Link href="/admin/house-ads">{vi ? 'Quảng cáo nội bộ' : 'House ads'}</Link>
          </>}
        </nav>
      )}
      {queue?.ok && applications?.ok ? (
        <ReviewDesk locale={locale} isAdmin={isAdmin}
          initialBuilds={((await queue.json()) as { builds: QueueBuild[] }).builds}
          initialStudios={((await applications.json()) as { studios: StudioApplication[] }).studios} />
      ) : (
        <section className="mx-auto max-w-[1360px] space-y-3 p-gutter-md sm:p-gutter-lg">
          <h1 className="font-headline text-headline-md">{vi ? 'Kiểm duyệt QA' : 'Admin QA'}</h1>
          <p role="alert">{queue?.status === 401
            ? vi ? 'Đăng nhập để tiếp tục.' : 'Sign in to continue.'
            : queue?.status === 403
              ? vi ? 'Bạn cần quyền kiểm duyệt.' : 'QA access is required.'
              : vi ? 'Không thể tải hàng đợi kiểm duyệt.' : 'Could not load the review queue.'}</p>
          {queue?.status === 401 && <Link href="/login" className="font-semibold underline">{vi ? 'Đăng nhập' : 'Sign in'}</Link>}
        </section>
      )}
    </div>
  );
}
