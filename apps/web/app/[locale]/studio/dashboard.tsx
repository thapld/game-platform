'use client';

import { Box, Upload } from 'lucide-react';
import { Suspense, useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from '../../../i18n/navigation';
import { ShellControls } from '../shell-controls';
import { BuildPreview } from './build-preview';
import { AnalyticsPanel } from './analytics-panel';
import { MetadataForm } from './metadata-form';
import {
  field, muted, panel, primary, secondary, StudioRequestError, studioRequest, studioUpload,
  type Build, type Dashboard, type Game, type Locale, type Metadata, type Studio, type Translate,
} from './model';

const pending = new Set<Build['status']>(['uploaded', 'checking']);

function statusText(status: Build['status'], t: Translate, live: boolean) {
  switch (status) {
    case 'pending_upload': return t('Awaiting upload', 'Chờ tải lên');
    case 'uploaded': return t('Queued', 'Trong hàng đợi');
    case 'checking': return t('Checking', 'Đang kiểm tra');
    case 'ready_for_review': return t('Ready for preview', 'Sẵn sàng chơi thử');
    case 'in_review': return t('In QA', 'Đang duyệt');
    case 'changes_requested': return t('Changes requested', 'Cần chỉnh sửa');
    case 'approved': return live ? t('Published', 'Đã phát hành') : t('Approved', 'Đã duyệt');
    case 'rejected': return t('Rejected', 'Đã từ chối');
  }
}

function BuildStatus({ build, game, t, onRetry, busy }: {
  build: Build; game: Game; t: Translate; onRetry: () => void; busy: boolean;
}) {
  const color = build.status === 'approved'
    ? 'bg-light-secondary-container text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container'
    : build.status === 'in_review'
      ? 'bg-accent text-on-accent'
      : build.status === 'rejected' || build.status === 'changes_requested'
        ? 'bg-light-error-container text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container'
        : 'bg-light-surface-container text-light-on-surface dark:bg-dark-surface-container dark:text-dark-on-surface';
  const failed = build.checks.filter(({ passed }) => !passed);
  return <div className="min-w-0">
    <span className={`inline-block rounded-full px-3 py-1 text-label-sm ${color}`}>{statusText(build.status, t, game.liveBuildId === build.id)}</span>
    {build.status === 'uploaded' && <button type="button" className="ml-2 text-label-sm underline" disabled={busy} onClick={onRetry}>{t('Retry queue', 'Gửi lại')}</button>}
    {(build.reviewNotes || failed.length > 0) && <details className="mt-1 break-words text-body-sm">
      <summary className="cursor-pointer">{t('Review details', 'Chi tiết đánh giá')}</summary>
      {build.reviewNotes && <p className="whitespace-pre-wrap">{build.reviewNotes}</p>}
      {failed.map(({ id, detail }) => <p key={id}>{detail ?? id}</p>)}
    </details>}
  </div>;
}

function BuildForm({ games, current, maxBytes, t, busy, progress, onSave, onCancel }: {
  games: Game[]; current: Game; maxBytes: number; t: Translate; busy: boolean; progress?: number;
  onSave: (gameId: string, version: string, file: File) => void; onCancel: () => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get('file');
    if (file instanceof File) onSave(String(data.get('game')), String(data.get('version')), file);
  }
  return <form onSubmit={submit} className={`${panel} grid gap-4`}>
    <h3 className="font-headline text-title-md">{t('Submit a build', 'Gửi bản dựng')}</h3>
    <fieldset disabled={busy} className="grid min-w-0 gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-label-md">
          {t('Game', 'Trò chơi')}
          <select name="game" className={field} defaultValue={current.id}>
            {games.map((game) => <option key={game.id} value={game.id}>{game.slug}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-label-md">
          {t('Build version', 'Phiên bản bản dựng')}
          <input data-testid="build-version" name="version" className={field} placeholder="1.0.0" maxLength={80} required />
        </label>
      </div>
      <label className="grid gap-1 text-label-md">
        {t('Build ZIP', 'Tệp ZIP bản dựng')}
        <input data-testid="build-file" name="file" type="file" accept=".zip,application/zip" className={field} required />
      </label>
      <p className={`text-body-sm ${muted}`}>{t(
        `Include index.html and the portal SDK script. ZIP limit: ${maxBytes / 1048576} MB.`,
        `Bao gồm index.html và mã SDK của cổng trò chơi. Giới hạn ZIP: ${maxBytes / 1048576} MB.`,
      )}</p>
      <div className="flex flex-wrap gap-2">
        <button data-testid="submit-build" className={primary} type="submit"><Upload size={16} aria-hidden /> {progress !== undefined
          ? t(`Uploading… ${Math.round(progress * 100)}%`, `Đang tải lên… ${Math.round(progress * 100)}%`)
          : busy ? t('Submitting…', 'Đang gửi…') : t('Submit build', 'Gửi bản dựng')}</button>
        <button className={secondary} type="button" onClick={onCancel}>{t('Cancel', 'Hủy')}</button>
      </div>
    </fieldset>
  </form>;
}

export function StudioDashboard({ locale }: { locale: Locale }) {
  const t: Translate = (en, vi) => locale === 'vi' ? vi : en;
  const [data, setData] = useState<Dashboard>();
  const [studioId, setStudioId] = useState('');
  const [editor, setEditor] = useState<'new' | (Game & Metadata)>();
  const [upload, setUpload] = useState<Game>();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [creatingStudio, setCreatingStudio] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<Error>();
  const reload = useCallback(async () => setData(await studioRequest<Dashboard>()), []);
  useEffect(() => {
    void reload().catch(setError);
  }, [reload]);
  const [previewId, setPreviewId] = useState<string>();
  const waiting = data?.studios.some(({ status }) => status === 'pending')
    || data?.builds.some(({ status }) => pending.has(status) || status === 'in_review');
  useEffect(() => {
    if (!waiting || busy) return;
    const timer = window.setInterval(() => void reload().catch(setError), 4000);
    return () => window.clearInterval(timer);
  }, [waiting, busy, reload]);

  const studio = data?.studios.find(({ id }) => id === studioId) ?? data?.studios[0];
  const myGames = data?.games.filter((game) => game.studioId === studio?.id) ?? [];
  const gameById = new Map(myGames.map((game) => [game.id, game]));
  const myBuilds = data?.builds.filter(({ gameId }) => gameById.has(gameId)) ?? [];
  const approved = studio?.status === 'approved';
  const number = new Intl.NumberFormat(locale);

  async function action(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    setNotice('');
    try {
      await work();
    } catch (error) {
      setError(error instanceof Error ? error : new Error(t('Studio request failed', 'Yêu cầu Studio thất bại')));
    } finally {
      setBusy(false);
    }
  }

  function createStudio(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    const name = String(input.get('name'));
    const agreementVersion = input.get('agreementVersion');
    void action(async () => {
      const { studio } = await studioRequest<{ studio: Studio }>('', 'POST', { name, agreementVersion });
      setStudioId(studio.id);
      setCreatingStudio(false);
      await reload();
    });
  }

  function editGame(gameId: string) {
    void action(async () => {
      const { game } = await studioRequest<{ game: Game & Metadata }>(`/games/${gameId}`);
      setUpload(undefined);
      setEditor(game);
    });
  }

  function saveGame(metadata: Metadata, slug: string) {
    if (!studio || !editor) return;
    void action(async () => {
      if (editor === 'new') await studioRequest(`/${studio.id}/games`, 'POST', { ...metadata, slug });
      else await studioRequest(`/games/${editor.id}`, 'PUT', metadata);
      setEditor(undefined);
      await reload();
      setNotice(t('Game saved.', 'Đã lưu trò chơi.'));
    });
  }

  async function submitBuild(id: string) {
    const { build } = await studioRequest<{ build: Build }>(`/builds/${id}/submit`, 'POST');
    setPreviewId(undefined);
    await reload();
    setNotice(build.status === 'in_review' ? t('Build sent for review.', 'Đã gửi bản dựng để duyệt.')
      : t('Build queued for checks.', 'Đã đưa bản dựng vào hàng đợi kiểm tra.'));
  }

  function uploadBuild(gameId: string, version: string, file: File) {
    void action(async () => {
      if (!data) return;
      if (file.size < 1) throw new Error(t('ZIP file cannot be empty.', 'Tệp ZIP không được rỗng.'));
      if (file.size > data.maxBuildBytes) throw new Error(t('ZIP exceeds the upload size limit.', 'ZIP vượt quá giới hạn tải lên.'));
      // The version field must precede the file so the API can validate it before streaming.
      const form = new FormData();
      form.append('version', version);
      form.append('file', file, file.name);
      setProgress(0);
      try {
        await studioUpload<{ build: Build }>(`/games/${encodeURIComponent(gameId)}/builds`, form, setProgress);
      } catch (error) {
        // A queue failure keeps the stored build; reload so "Retry queue" appears.
        await reload().catch(() => {});
        throw error;
      } finally {
        setProgress(undefined);
      }
      await reload();
      setUpload(undefined);
      setNotice(t('Build uploaded.', 'Đã tải bản dựng lên.'));
    });
  }

  function openUpload(game: Game) {
    setEditor(undefined);
    setUpload(game);
  }

  return <>
    <header className="sticky top-0 z-20 flex min-h-16 items-center justify-between gap-3 bg-light-surface-container-lowest px-4 py-3 shadow-sm dark:bg-dark-surface-container-lowest md:px-6">
      <div className="flex min-w-0 items-center gap-3 md:gap-8">
        <Link href="/" className="flex shrink-0 items-center gap-2 font-headline text-title-md">
          <span className="grid size-8 place-items-center rounded-md bg-light-primary text-white dark:bg-dark-primary dark:text-dark-on-primary"><Box size={18} aria-hidden /></span>
          Kinetic Studio
        </Link>
        <nav aria-label={t('Studio navigation', 'Điều hướng Studio')} className="hidden items-center gap-2 text-label-md md:flex">
          <a href="#overview" className="rounded-md bg-light-secondary-container px-3.5 py-1.5 text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">{t('Overview', 'Tổng quan')}</a>
          <a href="#games" className="rounded-md px-3.5 py-1.5 text-light-on-surface-variant hover:bg-light-surface-container-low dark:text-dark-on-surface-variant dark:hover:bg-dark-surface-container-low">{t('My Games', 'Trò chơi')}</a>
          <a href="#sdk" className="rounded-md px-3.5 py-1.5 text-light-on-surface-variant hover:bg-light-surface-container-low dark:text-dark-on-surface-variant dark:hover:bg-dark-surface-container-low">{t('SDK & Docs', 'SDK & Tài liệu')}</a>
        </nav>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <Suspense><ShellControls /></Suspense>
        {approved && myGames.length > 0 && <button data-testid="new-build" className={`${primary} hidden md:inline-flex`} type="button" onClick={() => openUpload(myGames[0])}>
          <Upload size={17} aria-hidden /> {t('Submit New Build', 'Gửi bản dựng mới')}
        </button>}
      </div>
    </header>

    <main id="overview" className="mx-auto grid max-w-[1280px] scroll-mt-20 gap-4 px-4 py-5 md:gap-6 md:px-6 md:py-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-headline text-headline-md md:hidden">{t('Studio Overview', 'Tổng quan Studio')}</h1>
          <h1 className="hidden font-headline text-headline-lg md:block">{t('Developer Dashboard', 'Bảng điều khiển nhà phát triển')}</h1>
          <p className={`mt-1 hidden text-body-md md:block ${muted}`}>{t('Manage HTML5 games and track build review.', 'Quản lý trò chơi HTML5 và theo dõi quá trình duyệt bản dựng.')}</p>
        </div>
        {approved && myGames.length > 0 && <button data-testid="new-build" type="button" className={`${primary} shrink-0 md:hidden`} onClick={() => openUpload(myGames[0])}>
          {t('+ New Build', '+ Gửi bản dựng')}
        </button>}
      </div>
      {error && <div role="alert" className="rounded-md bg-light-error-container p-3 text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container">
        {error instanceof StudioRequestError && error.status === 401
          ? <>{t('Sign in with a verified account to open Studio.', 'Đăng nhập bằng tài khoản đã xác minh để mở Studio.')} <Link href="/login" className="underline">{t('Sign in', 'Đăng nhập')}</Link></>
          : <>{error.message} {!data && <button className="underline" onClick={() => void action(reload)}>{t('Try again', 'Thử lại')}</button>}</>}
      </div>}
      {notice && <p role="status" className={muted}>{notice}</p>}
      {!data && !error && <p role="status">{t('Loading Studio…', 'Đang tải Studio…')}</p>}

      {data && (!studio || creatingStudio) && <form onSubmit={createStudio} className={`${panel} grid max-w-xl gap-3`}>
        <h2 className="font-headline text-title-md">{t('Create a studio', 'Tạo studio')}</h2>
        <p className={muted}>{t('Once approved, you can add games and submit builds for review.', 'Sau khi được duyệt, bạn có thể thêm trò chơi và gửi bản dựng để kiểm duyệt.')}</p>
        <label className="grid gap-1 text-label-md">{t('Studio name', 'Tên studio')}
          <input data-testid="studio-name" name="name" className={field} maxLength={100} required />
        </label>
        <p><Link href="/studio-agreement" target="_blank" className="underline">{t('Publishing agreement', 'Thỏa thuận phát hành')}</Link></p>
        <label className="flex items-center gap-2 text-label-md">
          <input type="checkbox" name="agreementVersion" value={data.agreementVersion} required />
          {t('I accept the publishing agreement', 'Tôi đồng ý với thỏa thuận phát hành')}
        </label>
        <div className="flex flex-wrap gap-2">
          <button data-testid="create-studio" className={primary} disabled={busy}>{t('Create studio', 'Tạo studio')}</button>
          {studio && <button type="button" className={secondary} disabled={busy} onClick={() => setCreatingStudio(false)}>{t('Cancel', 'Hủy')}</button>}
        </div>
      </form>}

      {studio && <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h2 className="min-w-0 break-words font-headline text-title-md">{studio.name}</h2>
            {approved && <span className={`rounded-full bg-light-surface-container px-3 py-1 font-mono text-mono-sm dark:bg-dark-surface-container ${muted}`}>
              ?ref={studio.refCode}
            </span>}
          </div>
          {data && data.studios.length > 1 && <label className="flex items-center gap-2 text-label-md">
            {t('Studio', 'Studio')}
            <select value={studio.id} className={field} disabled={busy} onChange={(event) => {
              setStudioId(event.target.value); setUpload(undefined); setEditor(undefined); setError(undefined); setNotice('');
            }}>
              {data.studios.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>}
        </div>
        {!approved && <div role="status" className={`${panel} flex flex-wrap items-center justify-between gap-3`}>
          <span>{studio.status === 'pending'
            ? t('Studio approval pending.', 'Studio đang chờ phê duyệt.')
            : t('Studio approval was declined.', 'Yêu cầu phê duyệt studio bị từ chối.')}</span>
          {studio.status === 'rejected' && !creatingStudio && <button type="button" className={secondary} onClick={() => setCreatingStudio(true)}>
            {t('Create another studio', 'Tạo studio khác')}
          </button>}
        </div>}
      </>}

      {approved && data && <>
        <section aria-label={t('Studio statistics', 'Thống kê Studio')} className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4">
          {[
            [t('Players', 'Người chơi'), number.format(myGames.reduce((count, game) => count + game.playerCount, 0))],
            [t('Estimated revenue', 'Doanh thu ước tính'), '—', t('50% portal · 100% studio referrals', '50% cổng trò chơi · 100% lượt giới thiệu')],
            [t('Load success rate', 'Tỉ lệ tải thành công'), '—'],
          ].map(([label, value, caption], index) => <div key={label} className={`${panel} grid gap-2 ${index === 2 ? 'hidden md:grid' : ''}`}>
            <span className={`text-label-md ${muted}`}>{label}</span>
            <strong className="font-headline text-title-lg tabular-nums md:text-display-lg">{value}</strong>
            {caption && <span className={`text-label-sm ${muted}`}>{caption}</span>}
          </div>)}
        </section>
        <section className={`${panel} grid gap-3`}>
          <h2 className="font-headline text-title-md md:text-headline-md">{t('Submitted Builds', 'Bản dựng đã gửi')}</h2>
          {!myBuilds.length && <p className={muted}>{t('No builds submitted yet.', 'Chưa gửi bản dựng.')}</p>}
          {!!myBuilds.length && <>
            <div className={`hidden grid-cols-[minmax(0,2fr)_1fr_1fr_2fr] gap-4 border-b border-light-outline/30 pb-2 text-label-md dark:border-dark-outline/40 md:grid ${muted}`}>
              <span>{t('Game', 'Trò chơi')}</span><span>{t('Version', 'Phiên bản')}</span>
              <span>{t('Players', 'Người chơi')}</span><span>{t('Status', 'Trạng thái')}</span>
            </div>
            <ul className="divide-y divide-light-outline/20 dark:divide-dark-outline/30">
              {myBuilds.map((build) => {
                const game = gameById.get(build.gameId)!;
                return <li key={build.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-x-4 gap-y-1 py-3 md:grid-cols-[minmax(0,2fr)_1fr_1fr_2fr]">
                  <span className="break-words font-headline text-title-md">{game.title[locale]}</span>
                  <span className="order-last break-words font-mono text-mono-sm md:order-none">{build.version}<span className="md:hidden"> · {number.format(game.playerCount)}</span></span>
                  <span className="hidden font-mono text-mono-sm md:block">{number.format(game.playerCount)}</span>
                  <div className="grid gap-2">
                    <BuildStatus build={build} game={game} t={t} busy={busy} onRetry={() => void action(() => submitBuild(build.id))} />
                    {build.status === 'ready_for_review' && <>
                      <button type="button" className={secondary} onClick={() => setPreviewId(build.id)}>{t('Play preview', 'Chơi thử')}</button>
                      <button type="button" className={primary} disabled={busy || !build.studioTestedAt} onClick={() => void action(() => submitBuild(build.id))}>
                        {t('Send for review', 'Gửi duyệt')}
                      </button>
                    </>}
                  </div>
                </li>;
              })}
            </ul>
          </>}
        </section>
        {previewId && <BuildPreview key={previewId} buildId={previewId} t={t} locale={locale} close={() => setPreviewId(undefined)} onTested={reload} />}
        <section id="games" className={`${panel} grid scroll-mt-20 gap-3`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-headline text-title-md md:text-headline-md">{t('My Games', 'Trò chơi')}</h2>
            <button data-testid="add-game" type="button" className={primary} disabled={busy} onClick={() => { setEditor('new'); setUpload(undefined); }}>{t('Add game', 'Thêm trò chơi')}</button>
          </div>
          {!myGames.length && <p className={muted}>{t('Add your first HTML5 game to submit a build.', 'Thêm trò chơi HTML5 đầu tiên để gửi bản dựng.')}</p>}
          {myGames.map((game) => <div key={game.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-light-surface-container-low p-3 dark:bg-dark-surface-container-low">
            <strong className="min-w-0 break-words">{game.title[locale]}</strong>
            <div className="flex flex-wrap gap-2">
              <label className={secondary}>
                <span>{t('Upload cover', 'Tải ảnh bìa')}</span>
                <input type="file" className="max-w-40 text-label-sm" accept="image/jpeg,image/png,image/webp" disabled={busy}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!file) return;
                    void action(async () => {
                      const form = new FormData();
                      form.append('file', file);
                      await studioUpload(`/games/${encodeURIComponent(game.id)}/cover`, form, () => undefined);
                      setNotice(t('Cover uploaded.', 'Đã tải ảnh bìa.'));
                      await reload();
                    });
                  }} />
              </label>
              <button type="button" className={secondary} disabled={busy} onClick={() => editGame(game.id)}>{t('Edit game', 'Sửa trò chơi')}</button>
              <button type="button" className={secondary} disabled={busy} onClick={() => openUpload(game)}>{t('New build', 'Bản dựng mới')}</button>
            </div>
          </div>)}
        </section>
        {editor && <MetadataForm key={editor === 'new' ? 'new' : editor.id} game={editor === 'new' ? undefined : editor}
          categories={data.categories} t={t} locale={locale} busy={busy} onSave={saveGame} onCancel={() => setEditor(undefined)} />}
        {upload && <BuildForm key={upload.id} current={upload} games={myGames} t={t} busy={busy} progress={progress} maxBytes={data.maxBuildBytes}
          onSave={uploadBuild} onCancel={() => setUpload(undefined)} />}
        <section id="sdk" className={`${panel} grid scroll-mt-20 gap-2`}>
          <h2 className="font-headline text-title-md md:text-headline-md">{t('SDK & Docs', 'SDK & Tài liệu')}</h2>
          <p className={`text-body-sm ${muted}`}>{t(
            'Load the portal SDK in your root index.html and call GPSDK.init(), GPSDK.game.loadingStop(), and GPSDK.game.gameplayStart(). Use your referral query ?ref= for 100% studio referral revenue share.',
            'Nạp SDK cổng trò chơi trong index.html gốc và gọi GPSDK.init(), GPSDK.game.loadingStop(), GPSDK.game.gameplayStart(). Dùng tham số giới thiệu ?ref= để nhận 100% doanh thu lượt giới thiệu.',
          )}</p>
          <p className="font-mono text-mono-sm">?ref={studio.refCode}</p>
        </section>
        <AnalyticsPanel studioId={studio.id} refCode={studio.refCode} locale={locale} fallbackPlayers={myGames.reduce((count, game) => count + game.playerCount, 0)} />
      </>}
    </main>
  </>;
}
