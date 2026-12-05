import { ArrowLeft, Code2 } from 'lucide-react';
import { setRequestLocale } from 'next-intl/server';
import { Suspense } from 'react';
import { Link } from '../../../../i18n/navigation';
import { ShellControls } from '../../shell-controls';
import { CopyCode } from './copy-code';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  return {
    title: locale === 'vi' ? 'Tài liệu GPSDK v1 — Kinetic Play' : 'GPSDK v1 Docs — Kinetic Play',
  };
}

export default async function SdkDocsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const vi = locale === 'vi';
  const t = (en: string, viText: string) => (vi ? viText : en);
  const copyLabel = t('Copy', 'Sao chép');
  const copiedLabel = t('Copied', 'Đã sao chép');
  const failedLabel = t('Copy failed', 'Không thể sao chép');

  const quickstartCode = `<script src="https://play.demover.site/sdk/v1.js"></script>
<script>await window.GPSDK.init();</script>`;

  const adsCode = `await window.GPSDK.ad.requestAd('rewarded', {
  adStarted: () => pauseAudio(),
  adFinished: () => grantReward(),
  adError: (code) => code === 'adsDisabled' && hideRewarded(),
});`;

  const leaderboardCode = `await window.GPSDK.leaderboard.submitScore('high', 14850);`;

  const lifecycleCode = `window.GPSDK.game.loadingStart();
window.GPSDK.game.loadingStop();
window.GPSDK.game.gameplayStart();
window.GPSDK.game.gameplayStop();`;

  return (
    <div className="min-h-screen bg-light-surface text-light-on-surface dark:bg-dark-surface dark:text-dark-on-surface">
      <header className="sticky top-0 z-20 flex min-h-14 items-center justify-between gap-4 bg-light-surface-container-lowest px-4 py-3 shadow-sm dark:bg-dark-surface-container-lowest md:px-6 md:py-3.5">
        <div className="flex items-center gap-2.5 md:gap-6">
          <Link
            href="/studio"
            aria-label={t('Back to Studio', 'Quay lại Studio')}
            className="grid size-8 place-items-center rounded-md bg-light-surface-container-low text-light-on-surface dark:bg-dark-surface-container md:hidden"
          >
            <ArrowLeft size={16} aria-hidden />
          </Link>
          <Link href="/studio" className="flex items-center gap-2.5">
            <span className="hidden size-9 place-items-center rounded-md bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary md:grid">
              <Code2 size={18} aria-hidden />
            </span>
            <span className="font-headline text-title-md">GPSDK v1</span>
          </Link>
          <nav aria-label={t('SDK navigation', 'Điều hướng SDK')} className="hidden items-center gap-2 md:flex">
            <a href="#quickstart" className="rounded-md bg-light-secondary-container px-3.5 py-1.5 text-label-md text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">
              {t('Quickstart', 'Cài đặt nhanh')}
            </a>
            <a href="#ads-api" className="rounded-md px-3.5 py-1.5 text-label-md text-light-on-surface-variant hover:bg-light-surface-container-low dark:text-dark-on-surface-variant dark:hover:bg-dark-surface-container">
              Ads API
            </a>
            <a href="#leaderboard-api" className="rounded-md px-3.5 py-1.5 text-label-md text-light-on-surface-variant hover:bg-light-surface-container-low dark:text-dark-on-surface-variant dark:hover:bg-dark-surface-container">
              Leaderboard API
            </a>
            <a href="#lifecycle" className="rounded-md px-3.5 py-1.5 text-label-md text-light-on-surface-variant hover:bg-light-surface-container-low dark:text-dark-on-surface-variant dark:hover:bg-dark-surface-container">
              {t('Lifecycle', 'Vòng đời')}
            </a>
          </nav>
        </div>
        <Suspense><ShellControls /></Suspense>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 px-4 py-4 md:gap-6 md:px-6 md:py-6">
        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-md md:text-headline-lg">
            {t('GPSDK v1 Integration Documentation', 'Tài liệu tích hợp GPSDK v1')}
          </h1>
          <p className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant md:text-body-md">
            {t(
              'Embed the portal SDK in index.html, report lifecycle events, request ads, and submit leaderboard scores.',
              'Tích hợp quảng cáo, vòng đời trò chơi và bảng xếp hạng chỉ với vài dòng JavaScript.',
            )}
          </p>
        </div>

        <section id="quickstart" className="flex scroll-mt-20 flex-col gap-2.5 rounded-lg bg-light-surface-container-lowest p-4 shadow-sm dark:bg-dark-surface-container-lowest md:gap-4 md:p-6">
          <h2 className="font-headline text-title-md md:text-headline-md">
            {t('1. Include the SDK in <head> and initialize', '1. Nhúng SDK vào thẻ <head>')}
          </h2>
          <CopyCode
            code={quickstartCode}
            dark
            copyLabel={copyLabel}
            copiedLabel={copiedLabel}
            failedLabel={failedLabel}
          />
          <p className="hidden text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant md:block">
            {t(
              'Use the configured portal origin URL with /sdk/v1.js for your deployment environment. Build checks verify the exact script src in root index.html.',
              'Dùng URL gốc đã cấu hình của cổng trò chơi kèm hậu tố /sdk/v1.js theo môi trường triển khai; kiểm tra bản dựng đối chiếu đúng src trong index.html.',
            )}
          </p>
        </section>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <section id="ads-api" className="flex scroll-mt-20 flex-col gap-2.5 rounded-lg bg-light-surface-container-lowest p-4 shadow-sm dark:bg-dark-surface-container-lowest md:gap-3 md:p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-headline text-title-md md:text-title-lg">ad.requestAd(type, callbacks)</h2>
              <span className="hidden shrink-0 rounded-full bg-accent px-2.5 py-0.5 text-label-sm text-on-accent md:inline-block">
                {t('Pre-roll via portal', 'Pre-roll từ cổng')}
              </span>
            </div>
            <p className="hidden text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant md:block">
              {t(
                "Request 'midgame' or 'rewarded'. Pre-roll runs on the portal. Handle adError (including 'adsDisabled').",
                "Gọi 'midgame' hoặc 'rewarded'. Pre-roll do cổng điều phối. Luôn xử lý adError (gồm mã 'adsDisabled').",
              )}
            </p>
            <CopyCode
              code={adsCode}
              copyLabel={copyLabel}
              copiedLabel={copiedLabel}
              failedLabel={failedLabel}
            />
          </section>

          <section id="leaderboard-api" className="flex scroll-mt-20 flex-col gap-2.5 rounded-lg bg-light-surface-container-lowest p-4 shadow-sm dark:bg-dark-surface-container-lowest md:gap-3 md:p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="truncate font-headline text-title-md md:text-title-lg">leaderboard.submitScore(boardId, score)</h2>
              <span className="hidden shrink-0 rounded-full bg-light-secondary-container px-2.5 py-0.5 text-label-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container md:inline-block">
                {t('Optional', 'Tùy chọn')}
              </span>
            </div>
            <p className="hidden text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant md:block">
              {t(
                'Submit scores to a boardId declared in Studio metadata within its configured min/max range.',
                'Gửi điểm lên boardId đã khai báo ở Studio trong khoảng min/max đã cấu hình.',
              )}
            </p>
            <CopyCode
              code={leaderboardCode}
              copyLabel={copyLabel}
              copiedLabel={copiedLabel}
              failedLabel={failedLabel}
            />
          </section>
        </div>

        <section id="lifecycle" className="flex scroll-mt-20 flex-col gap-2.5 rounded-lg bg-light-surface-container-lowest p-4 shadow-sm dark:bg-dark-surface-container-lowest md:gap-3 md:p-6">
          <h2 className="font-headline text-title-md md:text-headline-md">
            {t('4. Game lifecycle events', '4. Vòng đời trò chơi')}
          </h2>
          <p className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {t(
              'Call loadingStart(), loadingStop(), gameplayStart(), and gameplayStop() so the portal tracks launch speed and pauses banners during active play.',
              'Gọi loadingStart(), loadingStop(), gameplayStart() và gameplayStop() để cổng đo tốc độ khởi chạy và ẩn banner khi đang chơi.',
            )}
          </p>
          <CopyCode
            code={lifecycleCode}
            copyLabel={copyLabel}
            copiedLabel={copiedLabel}
            failedLabel={failedLabel}
          />
        </section>
      </main>
    </div>
  );
}
