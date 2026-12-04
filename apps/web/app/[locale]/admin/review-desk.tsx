'use client';

import { createAdController, createHostBridge } from '@gp/host-bridge';
import type { RuntimeCheck } from '@gp/db/studio';
import { CircleCheck, CircleX, Clock3, Gamepad2, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { qaCopy, type QaCopy } from './copy';
import { runtimeChecks, staticChecks, type QueueBuild, type StudioApplication } from './model';
import { RevenuePanel } from './revenue-panel';

const panel = 'rounded-lg bg-light-surface-container-lowest shadow-sm dark:bg-dark-surface-container-lowest';
const primary = 'rounded-md bg-light-primary px-4 py-2.5 text-label-lg text-light-on-primary shadow-sm dark:bg-dark-primary dark:text-dark-on-primary disabled:opacity-50';
const secondary = 'rounded-md bg-light-secondary-container px-4 py-2.5 text-label-lg text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container disabled:opacity-50';
const changes = 'rounded-md bg-light-error-container px-4 py-2.5 text-label-lg text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container disabled:opacity-50';
const muted = 'text-light-on-surface-variant dark:text-dark-on-surface-variant';

async function api<T>(path: string, signal: AbortSignal, body?: object) {
  const response = await fetch('/api/qa' + path, {
    cache: 'no-store', signal,
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result as T;
}

function message(error: unknown, copy: QaCopy) {
  if (error instanceof Error) {
    if (error.message === 'Required QA checks are incomplete') return copy.checksIncomplete;
    if (['Build already reviewed', 'Build is not in review', 'Studio application already reviewed'].includes(error.message)) return copy.alreadyReviewed;
    if (error.message === 'Invalid staged manifest') return copy.invalidManifest;
  }
  return copy.requestFailed;
}

function Cover({ url, className }: { url: string; className: string }) {
  return (
    <span aria-hidden className={`aspect-video shrink-0 place-items-center overflow-hidden rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low ${className}`}>
      {url ? <span className="size-full bg-cover bg-center" style={{ backgroundImage: `url(${JSON.stringify(url)})` }} />
        : <Gamepad2 size={20} />}
    </span>
  );
}

function buildSize(size: number, locale: string) {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(size / 1024 ** 2)} MB`;
}

function Check({ label, value, copy, detail }: {
  label: string;
  value?: boolean;
  copy: QaCopy;
  detail?: string;
}) {
  const Icon = value === undefined ? Clock3 : value ? CircleCheck : CircleX;
  const state = value === undefined ? copy.pending : value ? copy.passed : copy.failed;
  return (
    <li className="flex min-w-0 items-center gap-2.5 rounded-md bg-light-surface-container-low p-3 dark:bg-dark-surface-container-low">
      <Icon size={19} aria-hidden className={`shrink-0 ${value === false ? 'text-light-error dark:text-dark-error' : 'text-light-primary dark:text-dark-primary'}`} />
      <span className="min-w-0 break-words text-body-sm">
        <span>{label}</span>
        <span className={`block text-label-sm ${muted}`}>{state}</span>
        {detail && <span className={`block text-label-sm ${muted}`}>{detail}</span>}
      </span>
    </li>
  );
}

function BuildReview({ build, locale, onEvidence, onReviewed }: {
  build: QueueBuild;
  locale: 'en' | 'vi';
  onEvidence: (id: string, evidence: RuntimeCheck[]) => void;
  onReviewed: (id: string, decision: 'approve' | 'changes_requested') => void;
}) {
  const copy = qaCopy(locale);
  const iframe = useRef<HTMLIFrameElement>(null);
  const previewTask = useRef<AbortController | undefined>(undefined);
  const reviewTask = useRef<AbortController | undefined>(undefined);
  const bridge = useRef<ReturnType<typeof createHostBridge> | undefined>(undefined);
  const [previewUrl, setPreviewUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [notes, setNotes] = useState(build.reviewNotes ?? '');
  const [error, setError] = useState('');
  const evidence = build.runtimeChecks;
  const staticPassed = staticChecks.every((key) => build.checks.some((check) => check.id === key && check.passed))
    && build.checks.every((check) => check.passed);
  const canPublish = staticPassed && runtimeChecks.every((event) => evidence.includes(event));

  useEffect(() => () => {
    bridge.current?.close();
    previewTask.current?.abort();
    reviewTask.current?.abort();
  }, []);

  function closePreview() {
    bridge.current?.close();
    bridge.current = undefined;
    previewTask.current?.abort();
    previewTask.current = undefined;
    setPreviewUrl('');
    setLoading(false);
  }

  async function openPreview() {
    if (previewTask.current) return;
    const task = new AbortController();
    previewTask.current = task;
    setLoading(true);
    setError('');
    try {
      const path = `/builds/${encodeURIComponent(build.id)}`;
      const { url } = await api<{ url: string }>(path + '/preview', task.signal);
      if (task.signal.aborted) return;
      const gameUrl = new URL(url);
      if (gameUrl.origin === window.location.origin) throw new Error();
      const seen = new Set(evidence);
      async function record(event: RuntimeCheck) {
        if (seen.has(event)) return;
        seen.add(event);
        try {
          const result = await api<{ runtimeChecks: RuntimeCheck[] }>(path + '/runtime', task.signal, { event });
          if (!task.signal.aborted) onEvidence(build.id, result.runtimeChecks);
        } catch (error) {
          seen.delete(event);
          if (!task.signal.aborted) setError(message(error, copy));
        }
      }

      bridge.current = createHostBridge({
        host: window,
        frame: () => iframe.current?.contentWindow ?? null,
        gameOrigin: gameUrl.origin,
        ads: createAdController({ provider: { show: async () => 'adsDisabled' } }),
        systemInfo: { locale, countryCode: 'ZZ', device: matchMedia('(max-width: 767px)').matches ? 'mobile' : 'desktop', applicationType: 'browser' },
        onGameEvent: (event) => {
          if (event === 'init' || event === 'loadingStop' || event === 'gameplayStart') void record(event);
        },
      });
      setPreviewUrl(url);
    } catch (error) {
      if (!task.signal.aborted) {
        previewTask.current = undefined;
        setError(message(error, copy));
      }
    } finally {
      if (!task.signal.aborted) setLoading(false);
    }
  }

  async function review(decision: 'approve' | 'changes_requested') {
    if (reviewTask.current) return;
    const task = new AbortController();
    reviewTask.current = task;
    setReviewing(true);
    setError('');
    try {
      await api(`/builds/${encodeURIComponent(build.id)}/review`, task.signal, { decision, notes });
      if (!task.signal.aborted) onReviewed(build.id, decision);
    } catch (error) {
      if (!task.signal.aborted) setError(message(error, copy));
    } finally {
      if (!task.signal.aborted) {
        reviewTask.current = undefined;
        setReviewing(false);
      }
    }
  }

  return (
    <section aria-labelledby="qa-build-title" className={`${panel} grid min-w-0 gap-5 p-gutter-md shadow-md lg:col-span-7 lg:p-gutter-lg`}>
      <header className="flex items-center gap-3 lg:flex-wrap lg:items-start lg:justify-between">
        <Cover url={build.coverUrl} className="grid w-20 lg:hidden" />
        <div className="min-w-0 break-words">
          <h2 id="qa-build-title" className="font-title text-title-md lg:font-headline lg:text-headline-lg">{build.title[locale]} <span className="hidden break-all lg:inline">{build.version}</span></h2>
          <p className={`break-all font-mono text-mono-sm lg:hidden ${muted}`}>{build.version} · {buildSize(build.size, locale)}</p>
          <p className={`hidden text-body-sm lg:block ${muted}`}>
            <time dateTime={build.createdAt}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(build.createdAt))}</time>
            {build.studioName && ` · ${build.studioName}`}
          </p>
        </div>
        <span className="hidden shrink-0 rounded-full bg-accent px-3 py-1 text-label-md text-on-accent lg:inline-block">{copy.status}</span>
      </header>

      <div className="space-y-2.5">
        <h3 className="font-title text-title-md">{copy.staticChecks}</h3>
        <ul className="grid grid-cols-1 gap-3 min-[520px]:grid-cols-2">
          {staticChecks.map((label) => {
            const check = build.checks.find(({ id }) => id === label);
            return <Check key={label} label={copy.labels[label]} value={check?.passed} detail={check?.detail} copy={copy} />;
          })}
          {build.checks.filter((check) => !staticChecks.some((key) => key === check.id)).map((check) => (
            <Check key={check.id} label={check.id} value={check.passed} detail={check.detail} copy={copy} />
          ))}
        </ul>
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <h3 className="font-title text-title-md">{copy.runtimeChecks}</h3>
          {previewUrl
            ? <button type="button" className={secondary} onClick={closePreview}>{copy.closePreview}</button>
            : <button type="button" className={`${secondary} flex items-center gap-2`} disabled={loading || reviewing} onClick={() => void openPreview()}>
                <Play size={16} aria-hidden />{copy.preview}
              </button>}
        </div>
        {previewUrl && (
          <iframe ref={iframe} src={previewUrl} title={copy.previewTitle}
            className="aspect-video min-h-48 w-full rounded-md bg-dark-surface"
            sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms"
            allow="fullscreen; autoplay; gamepad" referrerPolicy="no-referrer" />
        )}
        <ul aria-live="polite" className="grid gap-2 sm:grid-cols-3">
          {runtimeChecks.map((event) => <Check key={event} label={event} value={evidence.includes(event) || undefined} copy={copy} />)}
        </ul>
        {!canPublish && <p className={`text-body-sm ${muted}`}>{copy.completeChecks}</p>}
      </div>

      <div className="grid gap-2">
        <label htmlFor="qa-notes" className="text-label-md">{copy.notes}</label>
        <textarea id="qa-notes" rows={3} maxLength={4000} value={notes} placeholder={copy.placeholder}
          onChange={(event) => setNotes(event.target.value)} disabled={reviewing}
          className="w-full rounded-md bg-light-surface-container-low p-3 text-body-md dark:bg-dark-surface-container-low" />
      </div>
      {error && <p role="alert" className="text-body-sm text-light-error dark:text-dark-error">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {reviewing && <span role="status" className={`text-label-sm ${muted}`}>{copy.sending}</span>}
        <button type="button" className={changes} disabled={reviewing} onClick={() => void review('changes_requested')}>{copy.changes}</button>
        <button type="button" className={primary} disabled={reviewing || !canPublish} onClick={() => void review('approve')}>{copy.publish}</button>
      </div>
    </section>
  );
}

export function ReviewDesk({ locale, initialBuilds, initialStudios, isAdmin = false }: {
  locale: 'en' | 'vi';
  initialBuilds: QueueBuild[];
  initialStudios: StudioApplication[];
  isAdmin?: boolean;
}) {
  const copy = qaCopy(locale);
  const [queue, setQueue] = useState(initialBuilds);
  const [selected, setSelected] = useState(initialBuilds[0]?.id);
  const [studios, setStudios] = useState(initialStudios);
  const [pendingStudio, setPendingStudio] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const build = queue.find(({ id }) => selected === id) ?? queue[0];
  const studioTask = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => studioTask.current?.abort(), []);

  async function reviewStudio(id: string, decision: 'approve' | 'reject') {
    if (studioTask.current) return;
    const task = new AbortController();
    studioTask.current = task;
    setPendingStudio(true);
    setError('');
    setNotice('');
    try {
      await api(`/studios/${encodeURIComponent(id)}/review`, task.signal, { decision });
      if (task.signal.aborted) return;
      setStudios((items) => items.filter((application) => application.id !== id));
      setNotice(copy.studioReviewed);
    } catch (error) {
      if (!task.signal.aborted) setError(message(error, copy));
    } finally {
      if (!task.signal.aborted) {
        studioTask.current = undefined;
        setPendingStudio(false);
      }
    }
  }

  return (
    <div className="mx-auto max-w-[1360px] space-y-gutter-lg px-4 py-gutter-md sm:px-gutter-lg sm:py-gutter-lg">
      {notice && <p role="status" className="rounded-md bg-light-secondary-container p-3 text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">{notice}</p>}
      <div className="grid grid-cols-1 items-start gap-gutter-lg lg:grid-cols-12">
        <section aria-labelledby="qa-mobile" className="grid gap-3 lg:hidden">
          <header className="flex flex-wrap items-center justify-between gap-2">
            <h1 id="qa-mobile" className="font-headline text-headline-md">{copy.heading}</h1>
            {build && <span className="rounded-full bg-accent px-2.5 py-0.5 text-label-sm text-on-accent">{copy.status}</span>}
          </header>
          {!build && <p className={`${panel} p-4 text-body-md ${muted}`}>{copy.empty}</p>}
          {queue.length > 1 && <select aria-label={copy.queue} value={build?.id}
            onChange={(event) => setSelected(event.target.value)}
            className="w-full min-w-0 rounded-md bg-light-surface-container-lowest p-2.5 text-body-sm shadow-sm dark:bg-dark-surface-container-lowest">
            {queue.map((item) => <option key={item.id} value={item.id}>{item.title[locale]} · {item.version}</option>)}
          </select>}
        </section>
        <section aria-labelledby="qa-queue" className="hidden min-w-0 gap-3 lg:col-span-5 lg:grid">
          <header className="flex flex-wrap items-center justify-between gap-2">
            <h1 id="qa-queue" className="font-headline text-headline-md">{copy.queue}</h1>
            <span className={`font-mono text-mono-sm ${muted}`}>{queue.length} {queue.length === 1 ? copy.build : copy.builds}</span>
          </header>
          {queue.length === 0 && <p className={`${panel} p-4 text-body-md ${muted}`}>{copy.empty}</p>}
          {queue.map((item) => (
            <button key={item.id} type="button" aria-pressed={build?.id === item.id} onClick={() => setSelected(item.id)}
              className={`flex min-w-0 items-center gap-3.5 rounded-lg p-4 text-left shadow-sm ${build?.id === item.id
                ? 'bg-light-secondary-container/70 dark:bg-dark-secondary-container/70' : `${panel} hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low`}`}>
              <Cover url={item.coverUrl} className="grid w-20" />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="min-w-0 break-words font-title text-title-md">{item.title[locale]}</span>
                  <span className="break-all font-mono text-mono-sm text-light-primary dark:text-dark-primary">{item.version}</span>
                </span>
                <span className={`block break-words text-body-sm ${muted}`}>
                  {[item.studioName, buildSize(item.size, locale)].filter(Boolean).join(' · ')}
                </span>
              </span>
            </button>
          ))}
        </section>
        {build && <BuildReview key={build.id} build={build} locale={locale} onEvidence={(id, evidence) => {
          setQueue((items) => items.map((item) => item.id === id
            ? { ...item, runtimeChecks: [...new Set([...item.runtimeChecks, ...evidence])] }
            : item));
        }} onReviewed={(id, decision) => {
          setQueue((items) => items.filter((item) => item.id !== id));
          setNotice(decision === 'approve' ? copy.published : copy.requested);
        }} />}
      </div>
      <section aria-labelledby="qa-applications" className={`${panel} grid gap-3 p-4 sm:p-gutter-lg`}>
        <h2 id="qa-applications" className="font-headline text-title-lg">{copy.studios}</h2>
        {studios.length === 0 && <p className={`text-body-sm ${muted}`}>{copy.noStudios}</p>}
        {error && <p role="alert" className="text-body-sm text-light-error dark:text-dark-error">{error}</p>}
        {studios.length > 0 && <ul className="grid gap-3">
          {studios.map((studio) => (
            <li key={studio.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-light-surface-container-low p-3 dark:bg-dark-surface-container-low">
              <span className="min-w-0 break-words font-title text-title-md">{studio.name}</span>
              <span className="flex flex-wrap gap-2">
                <button type="button" className={changes} disabled={pendingStudio} onClick={() => void reviewStudio(studio.id, 'reject')}>{copy.rejectStudio}</button>
                <button type="button" className={primary} disabled={pendingStudio} onClick={() => void reviewStudio(studio.id, 'approve')}>{copy.approveStudio}</button>
              </span>
            </li>
          ))}
        </ul>}
      </section>
      {isAdmin && <RevenuePanel locale={locale} />}
    </div>
  );
}
