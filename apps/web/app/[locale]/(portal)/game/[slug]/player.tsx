'use client';

import type { createAdController, createHostBridge, HouseCreative, Placement } from '@gp/host-bridge';
import { ArrowLeft, Maximize, Play, SkipForward, Star, Volume2, VolumeX } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { GameAuthPrompt } from '../../../(auth)/game-auth-prompt';
import { AccountLinkPrompt, type AccountLinkAnswer } from './account-link-prompt';
import { Link } from '../../../../../i18n/navigation';
import {
  DEFAULT_PLAYBACK_SETTINGS,
  frameStageClass,
  frameViewportStyle,
  resolveFrameOrientation,
  resolveSessionPlaybackSettings,
  type GamePlaybackSettings,
} from '../../../game-frame';
import { playButton } from '../../cards';
import { googleAdProvider, prepareGoogleAds } from './google-ads';
import { catalogCopy, formatPlayers, type Locale } from '../../copy';

interface AdSession {
  placement: Placement;
  finish: (completed: boolean) => void;
  startedAt: number;
  creative?: HouseCreative;
}

export function CatalogPlayer({ locale, title, image, gameId, gameUrl, playerCount, rating, adMode, google, sample }: {
  locale: Locale; title: string; image: { src: string; srcSet?: string; sizes?: string }; gameId: string; gameUrl: string | null; playerCount: number; rating: number;
  adMode: 'mock' | 'house' | 'disabled';
  google?: { publisher: string; testMode: boolean };
  sample: boolean;
}) {
  const copy = catalogCopy(locale);
  const iframe = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const bridge = useRef<ReturnType<typeof createHostBridge> | null>(null);
  const controller = useRef<ReturnType<typeof createAdController> | null>(null);
  const bannerContainer = useRef<HTMLDivElement>(null);
  const sessionIdRef = useRef<string | null>(null);
  const sessionPromiseRef = useRef<Promise<string | null> | null>(null);
  const startingRef = useRef(false);
  const mountedRef = useRef(true);
  const [ad, setAd] = useState<AdSession>();
  const [muted, setMuted] = useState(true);
  const [remaining, setRemaining] = useState(5);
  const [reward, setReward] = useState<(() => void) | null>(null);
  const rewardDialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<'idle' | 'starting' | 'loading' | 'ready' | 'playing'>('idle');
  const [authOpen, setAuthOpen] = useState(false);
  const closeAuth = useCallback(() => setAuthOpen(false), []);
  const linkAnswerRef = useRef<((answer: AccountLinkAnswer) => void) | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const answerLink = useCallback((answer: AccountLinkAnswer) => {
    const resolve = linkAnswerRef.current;
    linkAnswerRef.current = null;
    setLinkOpen(false);
    resolve?.(answer);
  }, []);
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  const [notice, setNotice] = useState(false);
  const [settings, setSettings] = useState<GamePlaybackSettings>(DEFAULT_PLAYBACK_SETTINGS);
  const [viewport, setViewport] = useState({ width: 1280, height: 900 });
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const syncViewport = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    const syncFullscreen = () => setIsFullscreen(document.fullscreenElement === stage.current);
    syncViewport();
    syncFullscreen();
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', syncViewport);
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', syncViewport);
      document.removeEventListener('fullscreenchange', syncFullscreen);
    };
  }, []);

  useEffect(() => {
    const overlay = dialog.current;
    if (ad && overlay && !overlay.open) overlay.showModal();
    if (ad) {
      const elapsed = () => setRemaining(Math.max(0, 5 - Math.floor((performance.now() - ad.startedAt) / 1_000)));
      elapsed();
      const tick = setInterval(elapsed, 200);
      return () => clearInterval(tick);
    }
    if (!ad && overlay?.open) overlay.close();
  }, [ad]);

  useEffect(() => {
    if (google) prepareGoogleAds(google.publisher, google.testMode);
  }, [google]);

  useEffect(() => {
    const prompt = rewardDialog.current;
    if (reward && !prompt?.open) prompt?.showModal();
    if (!reward && prompt?.open) prompt.close();
  }, [reward]);

  useEffect(() => {
    const queryRef = new URLSearchParams(window.location.search).get('ref')?.trim();
    if (queryRef) {
      void fetch('/api/events/referral', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ref: queryRef }),
      }).catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      linkAnswerRef.current?.('no');
      linkAnswerRef.current = null;
      bridge.current?.close();
      controller.current?.cancel();
      const endSession = (id: string) => {
        void fetch(`/api/player/sessions/${encodeURIComponent(id)}/end`, {
          method: 'POST',
          keepalive: true,
        }).catch(() => undefined);
      };
      if (sessionIdRef.current) {
        endSession(sessionIdRef.current);
        sessionIdRef.current = null;
      } else if (sessionPromiseRef.current) {
        void sessionPromiseRef.current.then((id) => {
          if (id) endSession(id);
        });
      }
    };
  }, []);

  async function trackEvent(
    eventType: 'loadingStart' | 'loadingStop' | 'gameplayStart' | 'gameplayStop' | 'happytime' | 'adImpression' | 'error' | 'launch',
    metadata?: Record<string, unknown>,
  ) {
    const sessionId = sessionIdRef.current ?? (sessionPromiseRef.current ? await sessionPromiseRef.current : null);
    void fetch('/api/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        gameId,
        eventType,
        ...(sessionId ? { sessionId } : {}),
        ...(metadata ? { metadata } : {}),
      }),
      keepalive: true,
    }).catch(() => undefined);
  }

  async function start() {
    if (startingRef.current || controller.current || !gameUrl) return;
    const gameOrigin = new URL(gameUrl).origin;
    if (gameOrigin === window.location.origin) {
      setNotice(true);
      return;
    }

    startingRef.current = true;
    setState('starting');
    const runtime = await import('@gp/host-bridge').catch(() => null);
    if (!mountedRef.current) return;
    if (!runtime) {
      startingRef.current = false;
      setNotice(true);
      setState('idle');
      return;
    }
    const { createAdController, createBannerController, createHostBridge, createPortalAchievements, createPortalAuth,
      createPortalData, createPortalLeaderboard, mockAdProvider, portalHouseAdProvider, h5AdProvider } = runtime;
    const sessionPromise = fetch('/api/player/sessions/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gameId }),
    })
      .then(async (res) => {
        if (!res.ok) return { sessionId: null, settings: resolveSessionPlaybackSettings(false) };
        const data = await res.json().catch(() => null) as { sessionId?: unknown; settings?: unknown } | null;
        return {
          sessionId: typeof data?.sessionId === 'string' ? data.sessionId : null,
          settings: resolveSessionPlaybackSettings(true, data),
        };
      })
      .catch(() => ({ sessionId: null, settings: resolveSessionPlaybackSettings(false) }));
    sessionPromiseRef.current = sessionPromise.then((result) => result.sessionId);
    const session = await sessionPromise;
    if (!mountedRef.current) return;
    if (session.sessionId) sessionIdRef.current = session.sessionId;
    const resolvedSettings = session.settings;
    setSettings(resolvedSettings);

    const overlay = (placement: Placement, signal: AbortSignal, creative?: HouseCreative) => new Promise<boolean>((resolve) => {
      function finish(completed: boolean) {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        setAd(undefined);
        resolve(completed);
      }
      function abort() { finish(false); }
      const timer = setTimeout(() => finish(true), 5_000);
      signal.addEventListener('abort', abort, { once: true });
      setAd({ placement, finish, startedAt: performance.now(), creative });
    });
    const houseAds = portalHouseAdProvider(overlay);
    const ads = createAdController({
      provider: google ? googleAdProvider(h5AdProvider, (show) => setReward(() => show), () => setReward(null))
        : adMode === 'mock' ? mockAdProvider(overlay)
        : adMode === 'house' ? houseAds : { show: async () => 'adsDisabled' },
      fallback: google ? houseAds : undefined,
      onImpression: () => { void trackEvent('adImpression'); },
      prerollEnabled: resolvedSettings.prerollEnabled,
      rewardedEnabled: resolvedSettings.rewardedEnabled,
    });
    controller.current = ads;
    bridge.current = createHostBridge({
      host: window,
      frame: () => iframe.current?.contentWindow ?? null,
      gameOrigin,
      auth: createPortalAuth(gameId, () => { setAuthOpen(true); return true; }, () => new Promise<AccountLinkAnswer>((resolve) => {
        // One prompt at a time; a concurrent request is declined.
        if (linkAnswerRef.current || !mountedRef.current) {
          resolve('no');
          return;
        }
        linkAnswerRef.current = resolve;
        setLinkOpen(true);
      })),
      achievements: createPortalAchievements(gameId),
      data: createPortalData(gameId),
      leaderboard: createPortalLeaderboard(gameId),
      banner: bannerContainer.current ? createBannerController({ container: bannerContainer.current, label: copy.advertisement }) : undefined,
      ads,
      initialSettings: { muteAudio: muted, disableChat: false },
      systemInfo: { locale, countryCode: 'ZZ', device: matchMedia('(max-width: 767px)').matches ? 'mobile' : 'desktop', applicationType: 'browser' },
      onGameEvent(event) {
        if (event === 'loadingStop' || event === 'gameplayStop') setState('ready');
        if (event === 'gameplayStart') setState('playing');
        if (event === 'loadingStart' || event === 'loadingStop' || event === 'gameplayStart' || event === 'gameplayStop' || event === 'happytime') {
          void trackEvent(event);
        }
        if (event === 'heartbeat' && sessionIdRef.current) {
          void fetch(`/api/player/sessions/${encodeURIComponent(sessionIdRef.current)}/heartbeat`, { method: 'POST' }).catch(() => undefined);
        }
      },
      onGameError(error) { void trackEvent('error', error); },
      onLaunch(ms) { void trackEvent('launch', { ms }); },
    });
    await ads.show('preroll', () => undefined);
    if (!mountedRef.current) return;
    setState('loading');
  }

  function fullscreen() {
    const operation = document.fullscreenElement ? document.exitFullscreen?.() : stage.current?.requestFullscreen?.();
    void operation?.catch(() => undefined);
  }

  function toggleMute() {
    bridge.current?.setSettings({ muteAudio: !muted });
    setMuted(!muted);
  }

  const mounted = state === 'loading' || state === 'ready' || state === 'playing';
  const orientation = mounted ? resolveFrameOrientation(settings.displayMode, viewport) : 'landscape';
  const frameStyle = mounted ? frameViewportStyle(orientation, isFullscreen) : undefined;
  const icon = 'grid size-9 shrink-0 place-items-center rounded-md bg-light-surface-container-lowest shadow-sm dark:bg-dark-surface-container';
  const action = 'flex min-h-8 items-center gap-1 rounded-md bg-light-surface-container-low px-3 text-label-md dark:bg-dark-surface-container';

  return (
    <>
      <header className="sticky top-0 z-20 -mx-4 -mt-4 -mb-1 flex h-[60px] items-center justify-between gap-3 bg-light-surface/95 px-4 shadow-sm dark:bg-dark-surface/95 lg:hidden">
        <Link aria-label={copy.back} href="/" className={icon}><ArrowLeft size={17} aria-hidden /></Link>
        <span className="truncate font-headline text-title-md">{title}</span>
        <button type="button" aria-label={copy.fullscreen} onClick={fullscreen} className={icon}><Maximize size={17} aria-hidden /></button>
      </header>
      <section data-testid="player" data-game-state={state} data-display-mode={settings.displayMode} data-frame-orientation={orientation} aria-label={title} className="overflow-hidden rounded-lg bg-light-surface-container-lowest shadow-md dark:bg-dark-surface-container-lowest">
        <div ref={stage} className={frameStageClass(orientation, mounted)}>
          {mounted && gameUrl ? (
            <>
              <h1 className="sr-only">{title}</h1>
              <div className="absolute inset-0 flex items-center justify-center [container-type:size]">
                <iframe ref={iframe} src={gameUrl} title={title} style={frameStyle} className={frameStyle ? 'border-0' : 'h-full w-full'}
                  sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-popups allow-popups-to-escape-sandbox"
                  allow="fullscreen; autoplay; gamepad" allowFullScreen />
              </div>
            </>
          ) : (
            <>
              {image.src && <img {...image} alt="" className="absolute inset-0 h-full w-full object-cover" fetchPriority="high" />}
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/60 p-4 text-center text-white lg:gap-4 lg:bg-black/65 lg:p-6">
                <span className="rounded-full bg-accent px-2.5 py-0.5 text-label-sm text-on-accent lg:px-3 lg:py-1 lg:text-label-md"><span className="hidden lg:inline">HTML5 · </span>{copy.instant}</span>
                <h1 className="text-balance font-display text-display-lg-mobile lg:text-display-lg">{title}</h1>
                {sample && <p className="hidden text-body-md text-white/90 lg:block">{copy.demo}</p>}
                {gameUrl
                  ? <button type="button" disabled={!hydrated || state === 'starting'} onClick={() => void start()} className={playButton}><Play size={15} fill="currentColor" aria-hidden />{copy.start}</button>
                  : <p className="text-body-md">{copy.unavailable}</p>}
                {notice && <p role="alert" className="text-body-md">{copy.unavailable}</p>}
              </div>
            </>
          )}
        </div>
        <div className="flex min-h-[52px] flex-wrap items-center justify-between gap-2 px-4 lg:min-h-[64px] lg:px-5">
          <span className="flex items-center gap-3"><strong className="hidden text-title-md lg:inline">{title}</strong><span className="font-mono text-mono-sm">{formatPlayers(playerCount)} {copy.players}</span></span>
          <div className="flex items-center gap-2">
            <span className={action}><Star size={15} aria-hidden />{rating.toFixed(1)}</span>
            <button className={`${action} max-lg:hidden`} type="button" onClick={fullscreen} aria-label={copy.fullscreen}><Maximize size={15} aria-hidden /></button>
          </div>
        </div>
      </section>
      <div ref={bannerContainer} data-testid="banner-slot" className="flex justify-center empty:hidden" />
      <GameAuthPrompt locale={locale} open={authOpen} close={closeAuth} />
      <AccountLinkPrompt title={title} open={linkOpen} respond={answerLink} copy={copy} />
      <dialog ref={dialog} aria-label={copy.advertisement}
        onCancel={(event) => { event.preventDefault(); ad?.finish(false); }}
        className="m-0 h-dvh max-h-none w-screen max-w-none overflow-auto bg-dark-surface text-dark-on-surface">
        {ad && (
          <div className="mx-auto flex min-h-full max-w-[1280px] flex-col gap-4 p-4 lg:gap-6 lg:p-6">
            <header className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <button aria-label={copy.back} type="button" onClick={() => ad.finish(false)} className="grid size-9 shrink-0 place-items-center rounded-md bg-dark-surface-container-low lg:size-10"><ArrowLeft size={19} aria-hidden /></button>
                <span className="min-w-0">
                  <strong className="block truncate font-headline text-title-md lg:text-title-lg">{title}</strong>
                  <span className="hidden text-body-sm text-dark-on-surface-variant lg:block">{copy.preroll}</span>
                </span>
              </div>
              <div className="rounded-full bg-dark-surface-container-low px-3 py-1 text-label-sm">{locale.toUpperCase()}</div>
            </header>
            <div className="flex flex-1 items-center lg:block">
              <section className="relative isolate flex min-h-[420px] w-full flex-col justify-between gap-6 overflow-hidden rounded-lg bg-dark-surface-container-lowest p-4 shadow-xl lg:aspect-video lg:p-5">
                {image.src && <img {...image} alt="" className="absolute inset-0 -z-10 h-full w-full object-cover opacity-25 lg:opacity-30" />}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="rounded-full bg-accent px-2.5 py-0.5 text-label-sm text-on-accent lg:px-3 lg:py-1">{copy.advertisement} · 0:0{remaining}</span>
                    <span className="hidden text-body-sm text-dark-on-surface-variant lg:inline">{copy.adSponsor}</span>
                  </div>
                  <button type="button" aria-label={copy.muteAd} aria-pressed={muted} onClick={toggleMute} className="grid size-8 place-items-center rounded-md bg-dark-surface-container lg:size-9">{muted ? <VolumeX size={17} aria-hidden /> : <Volume2 size={17} aria-hidden />}</button>
                </div>
                <div className="mx-auto flex w-full max-w-[464px] flex-col items-center gap-2 rounded-lg bg-dark-surface-container p-4 text-center shadow-lg lg:flex-row lg:gap-5 lg:p-6 lg:text-left">
                  <img src={ad.creative?.imageUrl ?? "/catalog-art/d04d2a8ab61e.jpg"} alt="" className="aspect-video w-full rounded-md object-cover lg:w-36 lg:shrink-0" />
                  <div className="space-y-2">
                    <span className="hidden text-label-sm text-dark-primary lg:block">{copy.adOffer}</span>
                    {ad.creative ? (
                      <Link href={`/game/${ad.creative.slug}`} className="font-headline text-headline-md underline">
                        {ad.creative.title[locale]}
                      </Link>
                    ) : <>
                      <h2 className="font-headline text-headline-md">{copy.adTitle}</h2>
                      <p className="text-body-sm text-dark-on-surface-variant">{copy.adDescription}</p>
                    </>}
                  </div>
                </div>
                <div className="flex flex-col gap-2 lg:gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="hidden font-mono text-mono-sm text-dark-on-surface-variant lg:inline">{copy.adLoading}</span>
                    <button type="button" onClick={() => ad.finish(true)} className="flex w-full items-center justify-center gap-2 rounded-md bg-dark-primary px-5 py-2.5 text-label-md text-dark-on-primary lg:w-auto">
                      {copy.continueGame}<SkipForward size={15} aria-hidden />
                    </button>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-dark-surface-container-high" aria-hidden><div className="h-full rounded-full bg-accent" style={{ width: `${(5 - remaining) * 20}%` }} /></div>
                </div>
              </section>
            </div>
          </div>
        )}
      </dialog>
      <dialog ref={rewardDialog} onCancel={() => setReward(null)} aria-label={copy.watchAd}
        className="m-auto max-w-sm rounded-lg bg-dark-surface-container p-6 text-dark-on-surface backdrop:bg-black/70">
        <p className="font-headline text-title-lg">{copy.watchAd}</p>
        <div className="mt-4 flex gap-3">
          <button type="button" className={playButton} onClick={() => { setReward(null); reward?.(); }}>{copy.watchAd}</button>
          <button type="button" onClick={() => setReward(null)}>{copy.back}</button>
        </div>
      </dialog>
    </>
  );
}
