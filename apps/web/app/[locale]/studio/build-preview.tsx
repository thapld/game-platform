'use client';

import { createAdController, createHostBridge, mockAdProvider } from '@gp/host-bridge';
import { useEffect, useRef, useState } from 'react';
import { panel, secondary, studioRequest, type Translate } from './model';

export function BuildPreview({ buildId, t, locale, close, onTested }: {
  buildId: string; t: Translate; locale: string; close: () => void; onTested: () => Promise<void>;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState(false);
  const [ad, setAd] = useState(false);
  const report = useRef(onTested);
  useEffect(() => { report.current = onTested; }, [onTested]);
  useEffect(() => {
    let disposed = false;
    let bridge: ReturnType<typeof createHostBridge> | undefined;
    let recorded = false;
    const base = `/builds/${encodeURIComponent(buildId)}`;
    void studioRequest<{ url: string }>(base + '/preview').then(({ url }) => {
      if (disposed) return;
      const gameOrigin = new URL(url).origin;
      if (gameOrigin === window.location.origin) throw new Error('Preview requires a separate origin');
      bridge = createHostBridge({
        host: window,
        frame: () => iframe.current?.contentWindow ?? null,
        gameOrigin,
        systemInfo: { locale, countryCode: 'ZZ', device: 'desktop', applicationType: 'browser' },
        ads: createAdController({ provider: mockAdProvider((_placement, signal) => new Promise((resolve) => {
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
        })) }),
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
  }, [buildId, locale]);
  return (
    <section className={`${panel} grid gap-3`} aria-label={t('Build preview', 'Chơi thử bản dựng')}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-headline text-title-md">{t('Build preview', 'Chơi thử bản dựng')}</h2>
        <button type="button" className={secondary} onClick={close}>{t('Close preview', 'Đóng bản chơi thử')}</button>
      </div>
      {error && <p role="alert">{t('Preview could not be loaded or recorded. Reopen it to try again.', 'Không thể tải hoặc ghi nhận bản chơi thử. Hãy mở lại để thử lại.')}</p>}
      {ad && <p role="status">{t('Preview advertisement', 'Quảng cáo mô phỏng')}</p>}
      {url && <iframe ref={iframe} src={url} title={t('Studio build preview', 'Bản dựng chơi thử')} className="aspect-video w-full"
        sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-popups allow-popups-to-escape-sandbox"
        allow="fullscreen; autoplay; gamepad" allowFullScreen />}
    </section>
  );
}
