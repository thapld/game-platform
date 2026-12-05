'use client';

import { ArrowLeft, ArrowRight, Check, FolderArchive, ImageIcon, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { Link } from '../../../../../../../i18n/navigation';
import { ShellControls } from '../../../../../shell-controls';
import {
  BUILD_VERSION_PATTERN,
  buildStatusColor,
  buildStatusText,
  displayModeLabel,
  field,
  formatBuildBytes,
  muted,
  panel,
  primary,
  secondary,
  StudioRequestError,
  studioRequest,
  studioUpload,
  type Build,
  type GameDetail,
  type GameDisplayMode,
  type GamePlaybackSettings,
  type Locale,
  type Translate,
} from '../../../../model';

const ZIP_MIME_TYPES = new Set([
  '',
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'application/zip-compressed',
  'application/octet-stream',
]);

function validateZipFile(file: File, maxBytes: number, t: Translate): string | null {
  if (file.size < 1) return t('ZIP file cannot be empty.', 'Tệp ZIP không được rỗng.');
  if (file.size > maxBytes) {
    return t(
      `ZIP exceeds the ${Math.round(maxBytes / 1048576)} MB upload limit.`,
      `Tệp ZIP vượt quá giới hạn ${Math.round(maxBytes / 1048576)} MB.`,
    );
  }
  const hasZipExt = file.name.toLowerCase().endsWith('.zip');
  const validMime = ZIP_MIME_TYPES.has(file.type.toLowerCase());
  if (!hasZipExt || !validMime) {
    return t('Build must be a .zip archive.', 'Bản dựng phải là tệp nén .zip.');
  }
  return null;
}

export function StudioUploadWizard({ gameId, locale }: { gameId: string; locale: Locale }) {
  const t: Translate = (en, vi) => (locale === 'vi' ? vi : en);
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);

  const [detail, setDetail] = useState<GameDetail>();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [version, setVersion] = useState('');
  const [draftDisplayMode, setDraftDisplayMode] = useState<GameDisplayMode>('landscape');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);

  const [savingMode, setSavingMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [reconciledBuild, setReconciledBuild] = useState<Build>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<Error>();

  const loadDetail = useCallback(async (syncDisplayMode = false) => {
    const loaded = await studioRequest<GameDetail>(`/games/${encodeURIComponent(gameId)}`);
    setDetail(loaded);
    if (syncDisplayMode) setDraftDisplayMode(loaded.settings.displayMode);
    return loaded;
  }, [gameId]);

  useEffect(() => {
    let active = true;
    void loadDetail(true).catch((err) => {
      if (active) setError(err instanceof Error ? err : new Error(t('Could not load game.', 'Không thể tải trò chơi.')));
    });
    return () => { active = false; };
  }, [loadDetail]);

  const detailHref = `/studio/games/${encodeURIComponent(gameId)}`;
  const prefix = locale === 'vi' ? '/vi' : '';

  async function saveDisplayMode() {
    setSavingMode(true);
    setError(undefined);
    setNotice('');
    try {
      const { settings } = await studioRequest<{ settings: GamePlaybackSettings }>(
        `/games/${encodeURIComponent(gameId)}/settings`,
        'PATCH',
        { displayMode: draftDisplayMode },
      );
      setDetail((prev) => (prev ? { ...prev, settings } : prev));
      setDraftDisplayMode(settings.displayMode);
      setNotice(t('Display mode saved.', 'Đã lưu chế độ màn hình.'));
    } catch (err) {
      setError(err instanceof Error ? err : new Error(t('Could not save display mode.', 'Không thể lưu chế độ màn hình.')));
    } finally {
      setSavingMode(false);
    }
  }

  function updateVersion(next: string) {
    setVersion(next);
    if (reconciledBuild) {
      setReconciledBuild(undefined);
      setNotice('');
      setError(undefined);
    }
  }

  function selectFile(file: File | null) {
    if (!file || !detail) return;
    setError(undefined);
    setNotice('');
    setReconciledBuild(undefined);
    const issue = validateZipFile(file, detail.maxBuildBytes, t);
    if (issue) {
      setSelectedFile(null);
      setError(new Error(issue));
      return;
    }
    setSelectedFile(file);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0] ?? null;
    selectFile(file);
  }

  function goToStep2() {
    setError(undefined);
    const trimmed = version.trim();
    if (!BUILD_VERSION_PATTERN.test(trimmed)) {
      setError(new Error(t(
        'Enter a valid build version (letters, digits, ., _, +, -).',
        'Nhập số phiên bản hợp lệ (chữ, số, ., _, +, -).',
      )));
      return;
    }
    setVersion(trimmed);
    setStep(2);
  }

  function goToStep3() {
    if (!detail) return;
    setError(undefined);
    if (!selectedFile) {
      setError(new Error(t('Choose a .zip build archive to continue.', 'Chọn tệp .zip bản dựng để tiếp tục.')));
      return;
    }
    const issue = validateZipFile(selectedFile, detail.maxBuildBytes, t);
    if (issue) {
      setError(new Error(issue));
      return;
    }
    setStep(3);
  }

  async function submitBuild() {
    if (!detail || !selectedFile || submitting) return;
    const trimmed = version.trim();
    if (!BUILD_VERSION_PATTERN.test(trimmed)) {
      setError(new Error(t('Enter a valid build version.', 'Nhập số phiên bản hợp lệ.')));
      return;
    }
    const issue = validateZipFile(selectedFile, detail.maxBuildBytes, t);
    if (issue) {
      setError(new Error(issue));
      return;
    }

    setSubmitting(true);
    setError(undefined);
    setNotice('');
    setReconciledBuild(undefined);
    setProgress(0);
    // Version precedes file so the API validates it before streaming bytes into object storage.
    const form = new FormData();
    form.append('version', trimmed);
    form.append('file', selectedFile, selectedFile.name);

    try {
      await studioUpload<{ build: Build }>(`/games/${encodeURIComponent(gameId)}/builds`, form, setProgress);
      router.push(`${prefix}${detailHref}`);
    } catch (uploadError) {
      const latest = await loadDetail(false).catch(() => null);
      const existing = latest?.builds.find((build) => build.version === trimmed);
      if (existing) {
        setReconciledBuild(existing);
        setNotice(t(
          `Build v${existing.version} is already recorded in history. Review its status below instead of re-uploading the ZIP.`,
          `Bản dựng v${existing.version} đã được ghi trong lịch sử. Kiểm tra trạng thái bên dưới thay vì gửi lại tệp ZIP.`,
        ));
        if (uploadError instanceof StudioRequestError && uploadError.status === 503) {
          setError(uploadError);
        }
      } else {
        setError(uploadError instanceof Error ? uploadError : new Error(t('Build upload failed.', 'Tải bản dựng thất bại.')));
      }
    } finally {
      setProgress(undefined);
      setSubmitting(false);
    }
  }

  async function retryChecks(buildId: string) {
    setRetrying(true);
    setError(undefined);
    setNotice('');
    try {
      const { build } = await studioRequest<{ build: Build }>(`/builds/${encodeURIComponent(buildId)}/retry-checks`, 'POST');
      setReconciledBuild(build);
      await loadDetail(false).catch(() => undefined);
      setNotice(t('Build checks queued.', 'Đã đưa bản dựng vào hàng đợi kiểm tra.'));
    } catch (err) {
      setError(err instanceof Error ? err : new Error(t('Could not retry checks.', 'Không thể thử lại kiểm tra.')));
    } finally {
      setRetrying(false);
    }
  }

  const steps = [
    { num: 1 as const, label: t('Game Details', 'Thông tin game') },
    { num: 2 as const, label: t('HTML5 Zip & Art', 'Gói HTML5 & Ảnh') },
    { num: 3 as const, label: t('Review & Submit', 'Kiểm tra & Gửi') },
  ];
  const maxMb = detail ? Math.round(detail.maxBuildBytes / 1048576) : 30;
  const hasUnsavedMode = Boolean(detail && draftDisplayMode !== detail.settings.displayMode);

  return (
    <div className="min-h-screen bg-light-surface text-light-on-surface dark:bg-dark-surface dark:text-dark-on-surface">
      <header className="sticky top-0 z-20 flex min-h-14 items-center justify-between gap-3 bg-light-surface-container-lowest px-4 py-2 shadow-sm dark:bg-dark-surface-container-lowest md:min-h-16 md:px-6 md:py-3">
        <div className="flex min-w-0 items-center gap-3 md:gap-4">
          <Link href={detail ? detailHref : '/studio'} aria-label={t('Back to game', 'Quay lại trò chơi')} className="grid size-9 shrink-0 place-items-center rounded-md bg-light-surface-container-low text-light-on-surface dark:bg-dark-surface-container">
            <ArrowLeft size={17} aria-hidden />
          </Link>
          <div className="min-w-0">
            <p className="truncate font-headline text-title-md leading-tight md:hidden">{t('Submit Build', 'Gửi bản dựng')}</p>
            <p className="hidden truncate font-headline text-title-md leading-tight md:block">{t('Submit New HTML5 Build', 'Gửi bản dựng HTML5 mới')}</p>
            <p className={`hidden truncate text-label-sm md:block ${muted}`}>{detail ? detail.game.title[locale] : 'Kinetic Studio'}</p>
          </div>
        </div>
        <Suspense><ShellControls /></Suspense>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-3.5 px-4 pt-4 pb-5 md:gap-6 md:px-6 md:py-6">
        {!detail && !error && <p role="status">{t('Loading build wizard…', 'Đang tải trình tải bản dựng…')}</p>}

        {error && (
          <div role="alert" className="rounded-md bg-light-error-container p-4 text-body-md text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container">
            {error instanceof StudioRequestError && error.status === 401 ? (
              <>
                {t('Sign in with a verified account to upload builds.', 'Đăng nhập bằng tài khoản đã xác minh để tải bản dựng.')}{' '}
                <Link href="/login" className="font-semibold underline">{t('Sign in', 'Đăng nhập')}</Link>
              </>
            ) : error instanceof StudioRequestError && error.status === 403 ? (
              <>
                {t('Studio approval is required before uploading builds.', 'Studio cần được phê duyệt trước khi tải bản dựng.')}{' '}
                <Link href="/studio" className="font-semibold underline">{t('Back to Studio', 'Quay lại Studio')}</Link>
              </>
            ) : error instanceof StudioRequestError && error.status === 404 ? (
              <>
                {t('Game not found or unavailable in this studio.', 'Không tìm thấy trò chơi hoặc bạn không có quyền truy cập.')}{' '}
                <Link href="/studio" className="font-semibold underline">{t('Back to Studio', 'Quay lại Studio')}</Link>
              </>
            ) : (
              error.message
            )}
          </div>
        )}

        {notice && (
          <p role="status" className="rounded-md bg-light-secondary-container p-3.5 text-body-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">
            {notice}
          </p>
        )}

        {detail && (
          <>
            <div className="px-1 md:hidden">
              <span className="font-label text-label-md text-light-primary dark:text-dark-primary">
                {t(`Step ${step} / 3 • ${steps[step - 1].label}`, `Bước ${step} / 3 • ${steps[step - 1].label}`)}
              </span>
            </div>

            <nav aria-label={t('Upload steps', 'Các bước tải lên')} className="hidden grid-cols-3 gap-3 md:grid">
              {steps.map((item) => {
                const active = item.num === step;
                const completed = item.num < step;
                const cardStyle = active
                  ? 'bg-light-primary text-light-on-primary shadow-sm dark:bg-dark-primary dark:text-dark-on-primary'
                  : completed
                    ? 'bg-light-secondary-container text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container'
                    : 'bg-light-surface-container-lowest text-light-on-surface-variant dark:bg-dark-surface-container-lowest dark:text-dark-on-surface-variant';
                const badgeStyle = active
                  ? 'bg-light-surface-container-lowest text-light-primary dark:bg-dark-on-primary dark:text-dark-primary'
                  : completed
                    ? 'bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary'
                    : 'bg-light-surface-container-high text-light-on-surface-variant dark:bg-dark-surface-container-high dark:text-dark-on-surface-variant';
                return (
                  <div key={item.num} className={`flex items-center gap-2.5 rounded-md p-3 ${cardStyle}`}>
                    <span className={`grid size-7 shrink-0 place-items-center rounded-full font-mono text-mono-sm ${badgeStyle}`}>
                      {completed ? <Check size={14} aria-hidden /> : item.num}
                    </span>
                    <span className="text-label-md">{item.label}</span>
                  </div>
                );
              })}
            </nav>

            {step === 1 && (
              <section className={`${panel} grid gap-5 shadow-md`}>
                <div className="grid gap-1">
                  <h1 className="font-headline text-headline-md md:text-headline-lg">{t('Game details & display mode', 'Thông tin game & chế độ màn hình')}</h1>
                  <p className={`text-body-md ${muted}`}>
                    {t('Verify the target game, enter the new version, and optionally update how the player frames this game.', 'Xác nhận trò chơi, nhập số phiên bản và cập nhật chế độ khung màn hình nếu cần.')}
                  </p>
                </div>

                <div className="grid gap-2 rounded-md bg-light-surface-container-low p-3.5 dark:bg-dark-surface-container">
                  <span className={`text-label-sm ${muted}`}>{t('Target game', 'Trò chơi đích')}</span>
                  <strong className="font-headline text-title-md">{detail.game.title[locale]}</strong>
                  <span className={`font-mono text-mono-sm ${muted}`}>{detail.game.slug} • ID: {detail.game.id}</span>
                </div>

                <label className="grid gap-1.5 text-label-md">
                  {t('Version', 'Số phiên bản')}
                  <input
                    data-testid="wizard-version"
                    type="text"
                    value={version}
                    maxLength={80}
                    placeholder="2.4.0"
                    onChange={(event) => updateVersion(event.target.value)}
                    className={`${field} font-mono text-mono-sm`}
                  />
                </label>

                <div className="grid gap-2 rounded-md bg-light-surface-container-low p-3.5 dark:bg-dark-surface-container">
                  <label htmlFor="wizard-display-mode" className="text-label-md">
                    {t('Display mode (game-wide setting)', 'Chế độ màn hình (cấu hình chung của game)')}
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      id="wizard-display-mode"
                      className={`${field} flex-1`}
                      value={draftDisplayMode}
                      disabled={savingMode}
                      onChange={(event) => setDraftDisplayMode(event.target.value as GameDisplayMode)}
                    >
                      <option value="landscape">{t('Landscape (16:9)', 'Ngang (16:9 Landscape)')}</option>
                      <option value="portrait">{t('Portrait (9:16)', 'Dọc (9:16 Portrait)')}</option>
                      <option value="adaptive">{t('Adaptive (auto-rotate)', 'Tự động thích ứng')}</option>
                    </select>
                    <button
                      type="button"
                      className={secondary}
                      disabled={savingMode}
                      onClick={() => void saveDisplayMode()}
                    >
                      {savingMode ? t('Saving…', 'Đang lưu…') : t('Save display mode', 'Lưu chế độ màn hình')}
                    </button>
                  </div>
                  {hasUnsavedMode && (
                    <p className="text-body-sm text-light-primary dark:text-dark-primary">
                      {t(
                        'Unsaved change — click "Save display mode" to apply it.',
                        'Thay đổi chưa được lưu — nhấn "Lưu chế độ màn hình" để áp dụng.',
                      )}
                    </p>
                  )}
                  {detail.game.status === 'published' && (
                    <p className={`text-body-sm ${muted}`}>
                      {t(
                        'Saving display mode applies to new play sessions of this published game.',
                        'Lưu chế độ màn hình sẽ áp dụng cho các phiên chơi mới của game đang phát hành.',
                      )}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2">
                  <Link href={detailHref} className={secondary}>{t('Back', 'Quay lại')}</Link>
                  <button type="button" className={primary} onClick={goToStep2}>
                    {t('Continue to ZIP package', 'Tiếp tục chọn gói ZIP')}
                    <ArrowRight size={16} aria-hidden />
                  </button>
                </div>
              </section>
            )}

            {step === 2 && (
              <section className={`${panel} grid gap-3.5 !p-5 shadow-md md:gap-5 md:!p-6`}>
                <div className="sr-only md:not-sr-only md:grid md:gap-1">
                  <h1 className="font-headline text-headline-md md:text-headline-lg">{t('Upload game bundle & cover art', 'Tải lên gói bản dựng & tài nguyên')}</h1>
                  <p className={`text-body-md ${muted}`}>
                    {t(
                      `Upload a .zip archive with index.html at root (max ${maxMb} MB).`,
                      `Hỗ trợ tệp nén .zip chứa index.html ở thư mục gốc (tối đa ${maxMb} MB).`,
                    )}
                  </p>
                </div>

                <div
                  onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={handleDrop}
                  className={`flex flex-col items-center justify-center gap-1.5 rounded-md p-4 text-center transition-colors md:gap-3 md:rounded-lg md:border-2 md:border-dashed md:p-8 ${dragging ? 'bg-light-secondary-container/40 md:border-light-primary dark:md:border-dark-primary' : 'bg-light-surface-container-low dark:bg-dark-surface-container md:border-light-outline/40 dark:md:border-dark-outline/50'}`}
                >
                  <div className="grid size-8 place-items-center rounded-full bg-light-secondary-container text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container md:size-12">
                    <FolderArchive size={18} aria-hidden />
                  </div>
                  <span className="font-title text-title-md">
                    {selectedFile
                      ? selectedFile.name
                      : t('Drop your .zip bundle here', 'Kéo thả tệp .zip vào đây')}
                  </span>
                  <div className="flex flex-wrap items-center justify-center gap-2 font-mono text-mono-sm tabular-nums">
                    <span className="text-light-primary dark:text-dark-primary">
                      {selectedFile
                        ? t(`${formatBuildBytes(selectedFile.size)} • Ready`, `${formatBuildBytes(selectedFile.size)} • Đã sẵn sàng`)
                        : t(`Max ${maxMb} MB`, `Tối đa ${maxMb} MB`)}
                    </span>
                    <label className="cursor-pointer font-sans text-label-md text-light-primary underline dark:text-dark-primary">
                      <span>{selectedFile ? t('Change ZIP', 'Đổi tệp') : t('Select .zip', 'Chọn tệp .zip')}</span>
                      <input
                        ref={fileInput}
                        data-testid="wizard-file"
                        type="file"
                        accept=".zip,application/zip"
                        className="sr-only"
                        onChange={(event) => {
                          const file = event.currentTarget.files?.[0] ?? null;
                          event.currentTarget.value = '';
                          selectFile(file);
                        }}
                      />
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-4">
                  <div className="grid gap-1.5 md:gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-label-md">{t('Current cover art', 'Ảnh bìa 16:9')}</span>
                      <Link href={detailHref} className="text-label-sm text-light-primary underline dark:text-dark-primary">
                        {t('Change cover', 'Đổi ảnh bìa')}
                      </Link>
                    </div>
                    {detail.game.coverUrl ? (
                      <img src={detail.game.coverUrl} alt={detail.game.title[locale]} className="aspect-video w-full rounded-md object-cover shadow-sm" />
                    ) : (
                      <div className="grid aspect-video w-full place-items-center rounded-md bg-light-surface-container-low text-light-on-surface-variant dark:bg-dark-surface-container">
                        <ImageIcon size={24} aria-hidden />
                      </div>
                    )}
                  </div>

                  <div className="hidden content-start gap-1.5 rounded-md bg-light-surface-container-low p-3.5 dark:bg-dark-surface-container sm:grid">
                    <span className={`text-label-sm ${muted}`}>{t('Build summary', 'Thông tin bản dựng')}</span>
                    <p className="font-mono text-mono-sm">v{version}</p>
                    <p className={`text-body-sm ${muted}`}>
                      {t('Saved display mode:', 'Chế độ màn hình đã lưu:')} {displayModeLabel(detail.settings.displayMode, t)}
                    </p>
                  </div>
                </div>

                <div className="grid gap-1.5 md:hidden">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="wizard-step2-version" className="text-label-md">{t('Version', 'Phiên bản')}</label>
                    <button
                      type="button"
                      className="text-label-sm text-light-primary underline dark:text-dark-primary"
                      onClick={() => setStep(1)}
                    >
                      {t('Back', 'Quay lại')}
                    </button>
                  </div>
                  <input
                    id="wizard-step2-version"
                    type="text"
                    value={version}
                    maxLength={80}
                    placeholder="2.4.0"
                    onChange={(event) => updateVersion(event.target.value)}
                    className={`${field} font-mono text-mono-sm`}
                  />
                </div>

                <div className="flex items-center justify-between gap-2 md:pt-2">
                  <button type="button" className={`${secondary} hidden md:inline-flex`} onClick={() => setStep(1)}>{t('Back', 'Quay lại')}</button>
                  <button type="button" className={`${primary} w-full md:w-auto`} onClick={goToStep3}>
                    {t('Continue to review', 'Tiếp tục kiểm tra')}
                    <ArrowRight size={16} aria-hidden />
                  </button>
                </div>
              </section>
            )}

            {step === 3 && (
              <section className={`${panel} grid gap-5 shadow-md`}>
                <div className="grid gap-1">
                  <h1 className="font-headline text-headline-md md:text-headline-lg">{t('Review & submit build', 'Kiểm tra & gửi bản dựng')}</h1>
                  <p className={`text-body-md ${muted}`}>
                    {t('Confirm all details before uploading the ZIP package to automated SDK checks.', 'Kiểm tra thông tin trước khi tải gói ZIP lên hệ thống kiểm tra SDK.')}
                  </p>
                </div>

                <dl className="grid gap-3 rounded-md bg-light-surface-container-low p-4 text-body-md dark:bg-dark-surface-container sm:grid-cols-2">
                  <div className="grid gap-0.5">
                    <dt className={`text-label-sm ${muted}`}>{t('Game', 'Trò chơi')}</dt>
                    <dd className="font-semibold">{detail.game.title[locale]} ({detail.game.slug})</dd>
                  </div>
                  <div className="grid gap-0.5">
                    <dt className={`text-label-sm ${muted}`}>{t('Version', 'Phiên bản')}</dt>
                    <dd className="font-mono text-mono-sm">v{version}</dd>
                  </div>
                  <div className="grid gap-0.5">
                    <dt className={`text-label-sm ${muted}`}>{t('ZIP package', 'Gói ZIP')}</dt>
                    <dd className="font-mono text-mono-sm break-all">
                      {selectedFile ? `${selectedFile.name} (${formatBuildBytes(selectedFile.size)})` : t('None selected', 'Chưa chọn tệp')}
                    </dd>
                  </div>
                  <div className="grid gap-0.5">
                    <dt className={`text-label-sm ${muted}`}>{t('Saved display mode', 'Chế độ màn hình đã lưu')}</dt>
                    <dd>{displayModeLabel(detail.settings.displayMode, t)}</dd>
                  </div>
                </dl>

                {hasUnsavedMode && (
                  <p className="rounded-md bg-light-surface-container-low p-3 text-body-sm dark:bg-dark-surface-container">
                    {t(
                      'Note: You have an unsaved display mode change in Step 1. Submitting the build only uploads the ZIP package.',
                      'Lưu ý: Bạn có thay đổi chế độ màn hình chưa lưu ở Bước 1. Gửi bản dựng chỉ tải lên gói ZIP.',
                    )}
                  </p>
                )}

                {reconciledBuild && (
                  <div className="grid gap-3 rounded-md bg-light-surface-container-low p-4 dark:bg-dark-surface-container">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong className="font-title text-title-md">v{reconciledBuild.version}</strong>
                      <span className={`rounded-full px-2.5 py-0.5 text-label-sm ${buildStatusColor(reconciledBuild.status)}`}>
                        {buildStatusText(reconciledBuild.status, t, detail.game.liveBuildId === reconciledBuild.id)}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Link href={`${detailHref}#build-${reconciledBuild.id}`} className={primary}>
                        {t('Open build in game details', 'Xem bản dựng ở chi tiết game')}
                      </Link>
                      {reconciledBuild.status === 'uploaded' && (
                        <button
                          type="button"
                          className={secondary}
                          disabled={retrying}
                          onClick={() => void retryChecks(reconciledBuild.id)}
                        >
                          {retrying ? t('Retrying…', 'Đang thử lại…') : t('Retry checks', 'Thử lại kiểm tra')}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between pt-2">
                  <button type="button" className={secondary} disabled={submitting} onClick={() => setStep(2)}>
                    {t('Back', 'Quay lại')}
                  </button>
                  <button
                    type="button"
                    data-testid="wizard-submit"
                    className={primary}
                    disabled={submitting || !selectedFile || Boolean(reconciledBuild)}
                    onClick={() => void submitBuild()}
                  >
                    <Upload size={16} aria-hidden />
                    {progress !== undefined
                      ? t(`Uploading… ${Math.round(progress * 100)}%`, `Đang tải lên… ${Math.round(progress * 100)}%`)
                      : submitting ? t('Submitting…', 'Đang gửi…') : t('Submit build', 'Gửi bản dựng')}
                  </button>
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
