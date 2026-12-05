'use client';

import { ArrowLeft, ImageIcon, Trophy, Upload } from 'lucide-react';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { Link } from '../../../../../i18n/navigation';
import { ShellControls } from '../../../shell-controls';
import { BuildPreview } from '../../build-preview';
import { MetadataForm } from '../../metadata-form';
import {
  buildStatusColor,
  buildStatusText,
  field,
  formatBuildBytes,
  muted,
  panel,
  pendingBuildStatuses,
  primary,
  secondary,
  StudioRequestError,
  studioRequest,
  studioUpload,
  type Build,
  type Category,
  type Dashboard,
  type GameDetail,
  type GameDisplayMode,
  type GamePlaybackSettings,
  type Locale,
  type Metadata,
  type Translate,
} from '../../model';

type AnalyticsGameRow = {
  gameId: string;
  plays: number;
  loadSuccessRate: number | null;
  totalRevenueCents: number;
};

function gameStatusLabel(status: GameDetail['game']['status'], t: Translate) {
  switch (status) {
    case 'published': return t('Published', 'Đang phát hành');
    case 'archived': return t('Archived', 'Đã lưu trữ');
    default: return t('Draft', 'Bản nháp');
  }
}

export function StudioGameDetail({ gameId, locale }: { gameId: string; locale: Locale }) {
  const t: Translate = (en, vi) => (locale === 'vi' ? vi : en);
  const [detail, setDetail] = useState<GameDetail>();
  const [categories, setCategories] = useState<Category[]>([]);
  const [gameStats, setGameStats] = useState<AnalyticsGameRow>();
  const [editing, setEditing] = useState(false);
  const [previewId, setPreviewId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [savingKey, setSavingKey] = useState<'displayMode' | 'preroll' | 'rewarded' | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<Error>();

  const [displayMode, setDisplayMode] = useState<GameDisplayMode>('landscape');
  const [prerollEnabled, setPrerollEnabled] = useState(true);
  const [rewardedEnabled, setRewardedEnabled] = useState(true);

  const load = useCallback(async (syncSettings = true) => {
    const next = await studioRequest<GameDetail>(`/games/${encodeURIComponent(gameId)}`);
    setDetail(next);
    if (syncSettings) {
      setDisplayMode(next.settings.displayMode);
      setPrerollEnabled(next.settings.prerollEnabled);
      setRewardedEnabled(next.settings.rewardedEnabled);
    }
    return next;
  }, [gameId]);

  useEffect(() => {
    let active = true;
    void load(true)
      .then((loaded) => {
        if (!active) return;
        void studioRequest<Dashboard>('')
          .then((dash) => { if (active) setCategories(dash.categories); })
          .catch(() => undefined);
        void studioRequest<{ games: AnalyticsGameRow[] }>(`/${encodeURIComponent(loaded.game.studioId)}/analytics`)
          .then((analytics) => {
            if (!active) return;
            const row = analytics.games.find((item) => item.gameId === loaded.game.id);
            if (row) setGameStats(row);
          })
          .catch(() => undefined);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err : new Error(t('Could not load game.', 'Không thể tải trò chơi.')));
      });
    return () => { active = false; };
  }, [load]);

  const waiting = detail?.builds.some(({ status }) => pendingBuildStatuses.has(status) || status === 'in_review');
  useEffect(() => {
    if (!waiting || busy || savingKey) return;
    const timer = window.setInterval(() => void load(false).catch(() => undefined), 4000);
    return () => window.clearInterval(timer);
  }, [waiting, busy, savingKey, load]);

  async function runAction(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    setNotice('');
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err : new Error(t('Studio request failed', 'Yêu cầu Studio thất bại')));
    } finally {
      setBusy(false);
    }
  }

  async function saveSetting(
    key: 'displayMode' | 'preroll' | 'rewarded',
    payload: Partial<GamePlaybackSettings>,
    message: string,
  ) {
    setSavingKey(key);
    setError(undefined);
    setNotice('');
    try {
      const { settings } = await studioRequest<{ settings: GamePlaybackSettings }>(
        `/games/${encodeURIComponent(gameId)}/settings`,
        'PATCH',
        payload,
      );
      setDetail((prev) => (prev ? { ...prev, settings } : prev));
      setNotice(message);
    } catch (err) {
      setError(err instanceof Error ? err : new Error(t('Could not save setting.', 'Không thể lưu cấu hình.')));
    } finally {
      setSavingKey(null);
    }
  }

  function saveMetadata(metadata: Metadata) {
    void runAction(async () => {
      await studioRequest(`/games/${encodeURIComponent(gameId)}`, 'PUT', metadata);
      setEditing(false);
      await load(false);
      setNotice(t('Game metadata saved.', 'Đã lưu thông tin trò chơi.'));
    });
  }

  function openMetadataEditor(focusLeaderboards = false) {
    setEditing(true);
    if (categories.length === 0) {
      void studioRequest<Dashboard>('')
        .then((dash) => setCategories(dash.categories))
        .catch(() => undefined);
    }
    if (focusLeaderboards) {
      window.requestAnimationFrame(() => {
        const fieldsets = document.querySelectorAll('form[data-testid="game-metadata"] fieldset');
        const target = fieldsets[fieldsets.length - 1];
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }

  function retryChecks(buildId: string) {
    void runAction(async () => {
      const { build } = await studioRequest<{ build: Build }>(`/builds/${encodeURIComponent(buildId)}/retry-checks`, 'POST');
      await load(false);
      setNotice(build.status === 'uploaded'
        ? t('Build checks re-queued.', 'Đã đưa bản dựng vào lại hàng đợi kiểm tra.')
        : t('Build status refreshed.', 'Đã cập nhật trạng thái bản dựng.'));
    });
  }

  function submitForReview(buildId: string) {
    void runAction(async () => {
      const { build } = await studioRequest<{ build: Build }>(`/builds/${encodeURIComponent(buildId)}/submit`, 'POST');
      setPreviewId(undefined);
      await load(false);
      setNotice(build.status === 'in_review'
        ? t('Build sent for review.', 'Đã gửi bản dựng để duyệt.')
        : t('Build queued for checks.', 'Đã đưa bản dựng vào hàng đợi kiểm tra.'));
    });
  }

  const number = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' });
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'short' });
  const latestBuild = detail?.builds[0];
  const wizardHref = `/studio/games/${encodeURIComponent(gameId)}/builds/new`;

  return (
    <div className="min-h-screen bg-light-surface text-light-on-surface dark:bg-dark-surface dark:text-dark-on-surface">
      <header className="sticky top-0 z-20 flex min-h-14 items-center justify-between gap-3 bg-light-surface-container-lowest px-4 py-2 shadow-sm dark:bg-dark-surface-container-lowest md:min-h-16 md:px-6 md:py-3">
        <div className="flex min-w-0 items-center gap-3 md:gap-4">
          <Link href="/studio" aria-label={t('Back to Studio', 'Quay lại Studio')} className="grid size-9 shrink-0 place-items-center rounded-md bg-light-surface-container-low text-light-on-surface dark:bg-dark-surface-container">
            <ArrowLeft size={17} aria-hidden />
          </Link>
          <div className="min-w-0">
            <p className="truncate font-headline text-title-md leading-tight">{detail ? detail.game.title[locale] : t('Game Details', 'Chi tiết trò chơi')}</p>
            <p className={`hidden text-label-sm md:block ${muted}`}>{t('Build Management & Settings', 'Quản lý bản dựng & Cấu hình')}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 md:gap-3">
          <Suspense><ShellControls /></Suspense>
          {detail && (
            <Link href={wizardHref} className={`${primary} hidden sm:inline-flex`}>
              <Upload size={16} aria-hidden />
              <span>{t('Upload Update', 'Cập nhật bản dựng')}</span>
            </Link>
          )}
        </div>
      </header>

      <main className="mx-auto grid max-w-[1280px] gap-3 px-4 pt-3 pb-5 md:gap-6 md:px-6 md:py-6">
        {!detail && !error && <p role="status">{t('Loading game details…', 'Đang tải chi tiết trò chơi…')}</p>}

        {error && (
          <div role="alert" className="rounded-md bg-light-error-container p-4 text-body-md text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container">
            {error instanceof StudioRequestError && error.status === 401 ? (
              <>
                {t('Sign in with a verified account to view this game.', 'Đăng nhập bằng tài khoản đã xác minh để xem trò chơi này.')}{' '}
                <Link href="/login" className="font-semibold underline">{t('Sign in', 'Đăng nhập')}</Link>
              </>
            ) : error instanceof StudioRequestError && error.status === 403 ? (
              <>
                {t('Studio approval is required to manage this game.', 'Studio cần được phê duyệt để quản lý trò chơi này.')}{' '}
                <Link href="/studio" className="font-semibold underline">{t('Back to Studio', 'Quay lại Studio')}</Link>
              </>
            ) : error instanceof StudioRequestError && error.status === 404 ? (
              <>
                {t('Game not found or unavailable in this studio.', 'Không tìm thấy trò chơi hoặc bạn không có quyền truy cập.')}{' '}
                <Link href="/studio" className="font-semibold underline">{t('Back to Studio', 'Quay lại Studio')}</Link>
              </>
            ) : (
              <>
                {error.message}{' '}
                {!detail && (
                  <button type="button" className="font-semibold underline" onClick={() => void runAction(() => load(true).then(() => undefined))}>
                    {t('Try again', 'Thử lại')}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {notice && (
          <p role="status" className="rounded-md bg-light-secondary-container p-3 text-body-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">
            {notice}
          </p>
        )}

        {detail && (
          <>
            <section className={`${panel} flex flex-col justify-between gap-2.5 !p-4 md:flex-row md:items-center md:gap-5 md:!p-6`}>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                {detail.game.coverUrl ? (
                  <img
                    src={detail.game.coverUrl}
                    alt={detail.game.title[locale]}
                    className="aspect-video w-full rounded-md object-cover shadow-sm sm:w-36 sm:shrink-0"
                  />
                ) : (
                  <div className="grid aspect-video w-full place-items-center rounded-md bg-light-surface-container-low text-light-on-surface-variant dark:bg-dark-surface-container sm:w-36 sm:shrink-0">
                    <ImageIcon size={24} aria-hidden />
                  </div>
                )}
                <div className="grid min-w-0 gap-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-start sm:gap-2.5">
                    <h1 className="hidden font-headline text-headline-md sm:block">{detail.game.title[locale]}</h1>
                    <p className={`font-mono text-mono-sm tabular-nums sm:hidden ${muted}`}>
                      {latestBuild ? `v${latestBuild.version} • ` : ''}{detail.game.slug}
                    </p>
                    <span className="rounded-full bg-light-secondary-container px-2.5 py-0.5 text-label-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">
                      {gameStatusLabel(detail.game.status, t)}
                    </span>
                  </div>
                  <p className={`hidden font-mono text-mono-sm tabular-nums sm:block ${muted}`}>
                    {latestBuild ? `v${latestBuild.version} • ` : ''}{detail.game.slug} • ID: {detail.game.id}
                  </p>
                </div>
              </div>

              <div className="grid shrink-0 grid-cols-2 gap-2.5 sm:grid-cols-3">
                <div className="grid rounded-md bg-light-surface-container-low px-4 py-2 dark:bg-dark-surface-container md:py-2.5">
                  <strong className="font-headline text-title-lg tabular-nums">{number.format(gameStats?.plays ?? detail.game.playerCount)}</strong>
                  <span className={`text-body-sm ${muted}`}>{t('Total Plays', 'Lượt chơi')}</span>
                </div>
                <div className="hidden rounded-md bg-light-surface-container-low px-4 py-2.5 dark:bg-dark-surface-container sm:grid">
                  <strong className="font-headline text-title-lg tabular-nums">
                    {gameStats && gameStats.loadSuccessRate !== null ? percent.format(gameStats.loadSuccessRate) : '—'}
                  </strong>
                  <span className={`text-body-sm ${muted}`}>{t('Load Rate', 'Tỉ lệ tải')}</span>
                </div>
                <div className="grid rounded-md bg-light-surface-container-low px-4 py-2 dark:bg-dark-surface-container md:py-2.5">
                  <strong className="font-headline text-title-lg tabular-nums">
                    {gameStats ? currency.format(gameStats.totalRevenueCents / 100) : '—'}
                  </strong>
                  <span className={`text-body-sm ${muted}`}>{t('Revenue', 'Doanh thu')}</span>
                </div>
              </div>
            </section>

            <div className="grid grid-cols-1 items-start gap-3 md:gap-6 lg:grid-cols-12">
              <section className={`${panel} order-2 grid gap-4 !p-4 md:!p-6 lg:order-1 lg:col-span-7`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-headline text-title-md md:text-headline-md">{t('Build History', 'Lịch sử bản dựng')}</h2>
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-md border border-light-outline/25 bg-light-surface-container-lowest px-3 py-1.5 text-label-sm font-medium text-light-on-surface dark:border-dark-outline/30 dark:bg-dark-surface-container-lowest dark:text-dark-on-surface md:min-h-10 md:border-0 md:bg-light-secondary-container md:px-4 md:py-2 md:text-label-md md:text-light-on-secondary-container md:dark:bg-dark-secondary-container md:dark:text-dark-on-secondary-container">
                      <span>{t('Upload cover', 'Đổi ảnh bìa')}</span>
                      <input
                        type="file"
                        className="sr-only"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={busy}
                        onChange={(event) => {
                          const file = event.currentTarget.files?.[0];
                          event.currentTarget.value = '';
                          if (!file) return;
                          void runAction(async () => {
                            const form = new FormData();
                            form.append('file', file);
                            await studioUpload(`/games/${encodeURIComponent(detail.game.id)}/cover`, form, () => undefined);
                            await load(false);
                            setNotice(t('Cover uploaded.', 'Đã tải ảnh bìa.'));
                          });
                        }}
                      />
                    </label>
                    <button type="button" className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-md border border-light-outline/25 bg-light-surface-container-lowest px-3 py-1.5 text-label-sm font-medium text-light-on-surface disabled:opacity-60 dark:border-dark-outline/30 dark:bg-dark-surface-container-lowest dark:text-dark-on-surface md:min-h-10 md:border-0 md:bg-light-secondary-container md:px-4 md:py-2 md:text-label-md md:text-light-on-secondary-container md:dark:bg-dark-secondary-container md:dark:text-dark-on-secondary-container" disabled={busy} onClick={() => openMetadataEditor(false)}>
                      {t('Edit metadata', 'Sửa thông tin')}
                    </button>
                    <Link href={wizardHref} className="inline-flex items-center justify-center gap-2 rounded-md border border-light-outline/25 bg-light-surface-container-lowest px-3 py-1.5 text-label-sm font-medium text-light-on-surface dark:border-dark-outline/30 dark:bg-dark-surface-container-lowest dark:text-dark-on-surface md:min-h-10 md:border-0 md:bg-light-secondary-container md:px-4 md:py-2 md:text-label-md md:text-light-on-secondary-container md:dark:bg-dark-secondary-container md:dark:text-dark-on-secondary-container">{t('New build', 'Bản dựng mới')}</Link>
                  </div>
                </div>
                {detail.builds.length === 0 ? (
                  <p className={muted}>{t('No builds uploaded for this game yet.', 'Chưa có bản dựng nào cho trò chơi này.')}</p>
                ) : (
                  <ul className="grid gap-3">
                    {detail.builds.map((build) => {
                      const failed = build.checks.filter(({ passed }) => !passed);
                      const isLive = detail.game.liveBuildId === build.id;
                      return (
                        <li
                          key={build.id}
                          id={`build-${build.id}`}
                          className="grid gap-3 rounded-md bg-light-surface-container-low p-3.5 dark:bg-dark-surface-container"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 grid gap-0.5">
                              <strong className="font-title text-title-md">
                                v{build.version} {isLive ? `• ${t('Live', 'Đang chạy')}` : ''}
                              </strong>
                              <span className={`font-mono text-mono-sm ${muted}`}>
                                {build.createdAt ? `${dateFormat.format(new Date(build.createdAt))} • ` : ''}
                                {formatBuildBytes(build.size)}
                              </span>
                            </div>
                            <span className={`rounded-full px-2.5 py-0.5 text-label-sm ${buildStatusColor(build.status)}`}>
                              {buildStatusText(build.status, t, isLive)}
                            </span>
                          </div>

                          {(build.reviewNotes || failed.length > 0) && (
                            <details className="break-words text-body-sm">
                              <summary className="cursor-pointer font-medium">{t('Review & check details', 'Chi tiết kiểm tra & đánh giá')}</summary>
                              {build.reviewNotes && <p className="mt-1 whitespace-pre-wrap">{build.reviewNotes}</p>}
                              {failed.map(({ id, detail: checkDetail }) => (
                                <p key={id} className="mt-1 text-light-error dark:text-dark-error">{checkDetail ?? id}</p>
                              ))}
                            </details>
                          )}

                          {(build.status === 'uploaded' || build.status === 'ready_for_review') && (
                            <div className="flex flex-wrap gap-2">
                              {build.status === 'uploaded' && (
                                <button type="button" className={secondary} disabled={busy} onClick={() => retryChecks(build.id)}>
                                  {t('Retry checks', 'Thử lại kiểm tra')}
                                </button>
                              )}
                              {build.status === 'ready_for_review' && (
                                <>
                                  <button type="button" className={secondary} onClick={() => setPreviewId(build.id)}>
                                    {t('Play preview', 'Chơi thử')}
                                  </button>
                                  <button
                                    type="button"
                                    className={primary}
                                    disabled={busy || !build.studioTestedAt}
                                    onClick={() => submitForReview(build.id)}
                                  >
                                    {t('Send for review', 'Gửi duyệt')}
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className={`${panel} order-1 grid gap-2 !p-4 md:gap-4 md:!p-6 lg:order-2 lg:col-span-5`}>
                <h2 className="font-headline text-title-md md:text-headline-md">{t('Ad & SDK Configuration', 'Cấu hình quảng cáo & SDK')}</h2>

                <div className="flex items-center justify-between gap-2 rounded-md bg-light-surface-container-low px-3 py-2.5 dark:bg-dark-surface-container md:p-3.5">
                  <label className="flex min-w-0 cursor-pointer items-center gap-2.5 text-body-sm md:text-body-md">
                    <input
                      type="checkbox"
                      checked={prerollEnabled}
                      disabled={savingKey === 'preroll'}
                      onChange={(event) => setPrerollEnabled(event.currentTarget.checked)}
                    />
                    <span className="truncate">{t('Pre-roll Video Ads', 'Quảng cáo trước trận (Pre-roll)')}</span>
                  </label>
                  <button
                    type="button"
                    className="shrink-0 rounded-md border border-light-outline/20 bg-light-surface-container-lowest px-2.5 py-1 text-label-sm text-light-on-surface disabled:opacity-60 dark:border-dark-outline/30 dark:bg-dark-surface-container-lowest dark:text-dark-on-surface md:border-0 md:bg-light-secondary-container md:text-light-on-secondary-container md:dark:bg-dark-secondary-container md:dark:text-dark-on-secondary-container"
                    disabled={savingKey === 'preroll'}
                    onClick={() => void saveSetting('preroll', { prerollEnabled }, t('Pre-roll setting saved.', 'Đã lưu cấu hình pre-roll.'))}
                  >
                    {savingKey === 'preroll' ? t('Saving…', 'Đang lưu…') : t('Save pre-roll', 'Lưu pre-roll')}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-md bg-light-surface-container-low px-3 py-2.5 dark:bg-dark-surface-container md:p-3.5">
                  <label className="flex min-w-0 cursor-pointer items-center gap-2.5 text-body-sm md:text-body-md">
                    <input
                      type="checkbox"
                      checked={rewardedEnabled}
                      disabled={savingKey === 'rewarded'}
                      onChange={(event) => setRewardedEnabled(event.currentTarget.checked)}
                    />
                    <span className="truncate">{t('Rewarded Video Ads', 'Quảng cáo nhận thưởng (Rewarded)')}</span>
                  </label>
                  <button
                    type="button"
                    className="shrink-0 rounded-md border border-light-outline/20 bg-light-surface-container-lowest px-2.5 py-1 text-label-sm text-light-on-surface disabled:opacity-60 dark:border-dark-outline/30 dark:bg-dark-surface-container-lowest dark:text-dark-on-surface md:border-0 md:bg-light-secondary-container md:text-light-on-secondary-container md:dark:bg-dark-secondary-container md:dark:text-dark-on-secondary-container"
                    disabled={savingKey === 'rewarded'}
                    onClick={() => void saveSetting('rewarded', { rewardedEnabled }, t('Rewarded setting saved.', 'Đã lưu cấu hình rewarded.'))}
                  >
                    {savingKey === 'rewarded' ? t('Saving…', 'Đang lưu…') : t('Save rewarded', 'Lưu rewarded')}
                  </button>
                </div>

                <div className="grid gap-1.5 rounded-md bg-light-surface-container-low px-3 py-2 dark:bg-dark-surface-container md:gap-2 md:p-3.5">
                  <label htmlFor="detail-display-mode" className="text-label-sm md:text-label-md">
                    {t('Display mode', 'Chế độ màn hình')}
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      id="detail-display-mode"
                      className={`${field} !h-8 flex-1 !py-1 !text-body-sm md:!h-10 md:!py-2 md:!text-body-md`}
                      value={displayMode}
                      disabled={savingKey === 'displayMode'}
                      onChange={(event) => setDisplayMode(event.target.value as GameDisplayMode)}
                    >
                      <option value="landscape">{t('Landscape (16:9)', 'Ngang (16:9 Landscape)')}</option>
                      <option value="portrait">{t('Portrait (9:16)', 'Dọc (9:16 Portrait)')}</option>
                      <option value="adaptive">{t('Adaptive (auto-rotate)', 'Tự động thích ứng')}</option>
                    </select>
                    <button
                      type="button"
                      className="shrink-0 rounded-md border border-light-outline/20 bg-light-surface-container-lowest px-2.5 py-1 text-label-sm font-medium text-light-on-surface disabled:opacity-60 dark:border-dark-outline/30 dark:bg-dark-surface-container-lowest dark:text-dark-on-surface md:min-h-10 md:border-0 md:bg-light-secondary-container md:px-4 md:py-2 md:text-label-md md:text-light-on-secondary-container md:dark:bg-dark-secondary-container md:dark:text-dark-on-secondary-container"
                      disabled={savingKey === 'displayMode'}
                      onClick={() => void saveSetting('displayMode', { displayMode }, t('Display mode saved.', 'Đã lưu chế độ màn hình.'))}
                    >
                      {savingKey === 'displayMode' ? t('Saving…', 'Đang lưu…') : t('Save display mode', 'Lưu chế độ màn hình')}
                    </button>
                  </div>
                  {detail.game.status === 'published' && (
                    <p className={`text-body-sm ${muted}`}>
                      {t('Changes apply to new play sessions of this published game.', 'Thay đổi áp dụng cho các phiên chơi mới của trò chơi đang phát hành.')}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-light-surface-container-low px-3 py-2 dark:bg-dark-surface-container md:gap-3 md:p-3.5">
                  <div className="flex items-center gap-2.5">
                    <Trophy size={16} aria-hidden className="text-light-primary dark:text-dark-primary md:size-[18px]" />
                    <div className="grid">
                      <span className="text-label-sm md:text-label-md">{t('Leaderboards', 'Bảng xếp hạng')}</span>
                      <span className={`text-body-sm ${muted}`}>
                        {t(`${detail.game.leaderboards.length} configured`, `Đã khai báo ${detail.game.leaderboards.length} bảng`)}
                      </span>
                    </div>
                  </div>
                  <button type="button" className="shrink-0 rounded-md border border-light-outline/20 bg-light-surface-container-lowest px-2.5 py-1 text-label-sm font-medium text-light-on-surface disabled:opacity-60 dark:border-dark-outline/30 dark:bg-dark-surface-container-lowest dark:text-dark-on-surface md:min-h-10 md:border-0 md:bg-light-secondary-container md:px-4 md:py-2 md:text-label-md md:text-light-on-secondary-container md:dark:bg-dark-secondary-container md:dark:text-dark-on-secondary-container" disabled={busy} onClick={() => openMetadataEditor(true)}>
                    {t('Edit leaderboards', 'Sửa bảng xếp hạng')}
                  </button>
                </div>
              </section>
            </div>

            {previewId && (
              <BuildPreview
                key={previewId}
                buildId={previewId}
                t={t}
                locale={locale}
                settings={detail.settings}
                close={() => setPreviewId(undefined)}
                onTested={async () => { await load(false); }}
              />
            )}

            {editing && (
              <MetadataForm
                key={detail.game.id}
                game={detail.game}
                categories={categories}
                t={t}
                locale={locale}
                busy={busy}
                onSave={(metadata) => saveMetadata(metadata)}
                onCancel={() => setEditing(false)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
