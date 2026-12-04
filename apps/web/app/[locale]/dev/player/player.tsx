'use client';

import { createAdController, createHostBridge, mockAdProvider, type Placement } from '@gp/host-bridge';
import { useLocale } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

interface MockAd {
  placement: Placement;
  finish: () => void;
}

export function DevPlayer({ gameUrl }: { gameUrl: string }) {
  const locale = useLocale();
  const iframe = useRef<HTMLIFrameElement>(null);
  const adDialog = useRef<HTMLDialogElement>(null);
  const bridge = useRef<ReturnType<typeof createHostBridge> | null>(null);
  const ads = useRef<ReturnType<typeof createAdController> | null>(null);
  const [mockAd, setMockAd] = useState<MockAd>();
  const [playing, setPlaying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [events, setEvents] = useState<string[]>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (mockAd && !adDialog.current?.open) adDialog.current?.showModal();
    if (!mockAd && adDialog.current?.open) adDialog.current.close();
  }, [mockAd]);

  useEffect(() => {
    return () => {
      bridge.current?.close();
      ads.current?.cancel();
    };
  }, []);

  async function start() {
    if (ads.current) return;
    const gameOrigin = new URL(gameUrl).origin;
    if (window.location.origin === gameOrigin) {
      setNotice('The game must be hosted on a separate origin.');
      return;
    }
    setStarting(true);
    const controller = createAdController({
      provider: mockAdProvider((placement, signal) => new Promise((resolve) => {
        function cleanup(shown: boolean) {
          clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
          setMockAd(undefined);
          resolve(shown);
        }
        function abort() { cleanup(false); }
        const timeout = setTimeout(abort, 8_000);
        signal.addEventListener('abort', abort, { once: true });
        setMockAd({ placement, finish: () => cleanup(true) });
      })),
    });
    ads.current = controller;
    bridge.current = createHostBridge({
      host: window,
      frame: () => iframe.current?.contentWindow ?? null,
      gameOrigin,
      ads: controller,
      systemInfo: { locale, countryCode: 'ZZ', device: matchMedia('(max-width: 767px)').matches ? 'mobile' : 'desktop', applicationType: 'browser' },
      onGameEvent: (event) => setEvents((previous) => [...previous.slice(-49), event]),
    });

    await controller.show('preroll', () => undefined);
    setStarting(false);
    setPlaying(true);
  }

  return (
    <section className="mx-auto max-w-4xl space-y-5 p-gutter-md lg:p-gutter-lg">
      <h1 className="font-headline text-headline-lg">SDK test player</h1>
      {!playing && (
        <button type="button" disabled={starting} onClick={() => void start()} className="rounded-md bg-light-primary px-4 py-3 text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary">
          Play sample game
        </button>
      )}
      {notice && <p role="alert">{notice}</p>}
      {playing && (
        <iframe ref={iframe} src={gameUrl} title="Sample game" className="h-[26rem] w-full rounded-lg bg-dark-surface"
          sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-popups allow-popups-to-escape-sandbox"
          allow="fullscreen; autoplay; gamepad" />
      )}
      <dialog ref={adDialog} onCancel={(event) => event.preventDefault()} className="w-11/12 max-w-sm rounded-lg bg-light-surface p-6 text-light-on-surface backdrop:bg-black/70 dark:bg-dark-surface dark:text-dark-on-surface" aria-labelledby="mock-ad-heading">
        <h2 id="mock-ad-heading" className="font-headline text-headline-md">
          {mockAd?.placement === 'preroll' ? 'Mock preroll' : `Mock ${mockAd?.placement ?? ''} ad`}
        </h2>
        <button type="button" onClick={mockAd?.finish} className="mt-4 rounded-md bg-light-primary px-4 py-3 text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary">
          Finish mock ad
        </button>
      </dialog>
      <section aria-labelledby="sdk-events-heading" className="rounded-lg bg-light-surface-container p-4 dark:bg-dark-surface-container">
        <h2 id="sdk-events-heading" className="font-headline text-headline-md">SDK events</h2>
        <ol aria-labelledby="sdk-events-heading" aria-live="polite" className="mt-2 space-y-1 font-mono text-body-sm">
          {events.map((event, index) => <li key={index}>{event}</li>)}
        </ol>
      </section>
    </section>
  );
}
