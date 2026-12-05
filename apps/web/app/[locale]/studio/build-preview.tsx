'use client';

import { createAdController, createHostBridge, mockAdProvider } from '@gp/host-bridge';
import { Maximize } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PLAYBACK_SETTINGS,
  frameStageClass,
  frameViewportStyle,
  resolveFrameOrientation,
  type GamePlaybackSettings,
} from '../game-frame';
import { panel, secondary, studioRequest, type Translate } from './model';

export function BuildPreview({ buildId, gameId, t, locale, settings, close, onTested }: {
  buildId: string; gameId?: string; t: Translate; locale: string; settings?: GamePlaybackSettings; close: () => void; onTested: () => Promise<void>;
} & ({ gameId: string } | { settings: GamePlaybackSettings })) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState(false);
  const [ad, setAd] = useState(false);
  const [fetchedSettings, setFetchedSettings] = useState<GamePlaybackSettings>();
  const [viewport, setViewport] = useState({ width: 1280, height: 900 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const report = useRef(onTested);
  const activeSettings = settings ?? fetchedSettings ?? DEFAULT_PLAYBACK_SETTINGS;
  const { displayMode } = activeSettings;
  const propPreroll = settings?.prerollEnabled;
  const propRewarded = settings?.rewardedEnabled;
  useEffect(() => { report.current = onTested; }, [onTested]);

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
    let disposed = false;
    let bridge: ReturnType<typeof createHostBridge> | undefined;
    let recorded = false;
    const base = `/builds/${encodeURIComponent(buildId)}`;
    const hasPropSettings = propPreroll !== undefined && propRewarded !== undefined;
    const settingsPromise: Promise<Pick<GamePlaybackSettings, 'prerollEnabled' | 'rewardedEnabled'> | GamePlaybackSettings> = hasPropSettings
      ? Promise.resolve({ prerollEnabled: propPreroll, rewardedEnabled: propRewarded })
      : gameId
        ? studioRequest<{ settings: GamePlaybackSettings }>(`/games/${encodeURIComponent(gameId)}`).then((res) => res.settings)
        : Promise.resolve(DEFAULT_PLAYBACK_SETTINGS);
    void Promise.all([
      studioRequest<{ url: string }>(base + '/preview'),
      settingsPromise,
    ]).then(([{ url }, resolved]) => {
      if (disposed) return;
      if (!hasPropSettings && 'displayMode' in resolved) setFetchedSettings(resolved);
      const gameOrigin = new URL(url).origin;
      if (gameOrigin === window.location.origin) throw new Error('Preview requires a separate origin');
      bridge = createHostBridge({
        host: window,
        frame: () => iframe.current?.contentWindow ?? null,
        gameOrigin,
        systemInfo: { locale, countryCode: 'ZZ', device: 'desktop', applicationType: 'browser' },
        ads: createAdController({
          prerollEnabled: resolved.prerollEnabled,
          rewardedEnabled: resolved.rewardedEnabled,
          provider: mockAdProvider((_placement, signal) => new Promise((resolve) => {
            const onAbort = () => finish(false);
            function finish(completed: boolean) {
              clearTimeout(timer);
              signal.removeEventListener('abort', onAbort);
              if (!disposed) setAd(false);
              resolve(completed);
            }
            const timer = setTimeout(() => finish(true), 1_000);
            setAd(true);
            signal.addEventListener('abort', onAbort, { once: true });
          })),
        }),
        onGameEvent: (event) => {
          if (event !== 'gameplayStart' || recorded || disposed) return;
          recorded = true;
          void studioRequest(base + '/tested', 'POST', {}).then(() => report.current()).catch(() => {
            recorded = false;
            if (!disposed) setError(true);
          });
        },
      });
      setUrl(url);
    }).catch(() => { if (!disposed) setError(true); });
    return () => { disposed = true; bridge?.close(); };
  }, [buildId, gameId, locale, propPreroll, propRewarded]);

  const orientation = resolveFrameOrientation(displayMode, viewport);
  const frameStyle = frameViewportStyle(orientation, isFullscreen);

  function fullscreen() {
    const operation = document.fullscreenElement ? document.exitFullscreen?.() : stage.current?.requestFullscreen?.();
    void operation?.catch(() => undefined);
  }

  return (
    <section className={`${panel} grid gap-3`} aria-label={t('Build preview', 'Chơi thử bản dựng')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-headline text-title-md">{t('Build preview', 'Chơi thử bản dựng')}</h2>
        <div className="flex items-center gap-2">
          {url && (
            <button type="button" className={secondary} onClick={fullscreen}>
              <Maximize size={15} aria-hidden /> {t('Fullscreen', 'Toàn màn hình')}
            </button>
          )}
          <button type="button" className={secondary} onClick={close}>{t('Close preview', 'Đóng bản chơi thử')}</button>
        </div>
      </div>
      {error && <p role="alert">{t('Preview could not be loaded or recorded. Reopen it to try again.', 'Không thể tải hoặc ghi nhận bản chơi thử. Hãy mở lại để thử lại.')}</p>}
      {ad && <p role="status">{t('Preview advertisement', 'Quảng cáo mô phỏng')}</p>}
      {url && (
        <div ref={stage} data-display-mode={displayMode} data-frame-orientation={orientation} className={frameStageClass(orientation, true)}>
          <div className="absolute inset-0 flex items-center justify-center [container-type:size]">
            <iframe
              ref={iframe}
              src={url}
              title={t('Studio build preview', 'Bản dựng chơi thử')}
              style={frameStyle}
              className={frameStyle ? 'border-0' : 'h-full w-full'}
              sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-popups allow-popups-to-escape-sandbox"
              allow="fullscreen; autoplay; gamepad"
              allowFullScreen
            />
          </div>
        </div>
      )}
    </section>
  );
}
