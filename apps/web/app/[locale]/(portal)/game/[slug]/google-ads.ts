'use client';

import { h5AdProvider, type AdProvider } from '@gp/host-bridge';

let googleAds: { ready: boolean; enqueue: (value: unknown) => void } | undefined;

export function prepareGoogleAds(publisher: string, testMode: boolean) {
  if (googleAds) return;
  const host = window as Window & { adsbygoogle?: { push: (value: unknown) => void } };
  const queue: unknown[] = [];
  host.adsbygoogle ??= queue;
  const state = {
    ready: false,
    enqueue(value: unknown) { host.adsbygoogle?.push(value); },
  };
  googleAds = state;
  state.enqueue({ preloadAdBreaks: 'on', onReady: () => { state.ready = true; } });
  const loader = document.createElement('script');
  loader.async = true;
  loader.crossOrigin = 'anonymous';
  loader.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(publisher)}`;
  if (testMode) loader.dataset.adbreakTest = 'on';
  document.head.append(loader);
}

export function googleAdProvider(offerReward: (showAd: () => void) => void, closeReward: () => void): AdProvider {
  const provider = h5AdProvider({
    enabled: true,
    adConfig: () => undefined, // The loader preloads once per page.
    adBreak: (placement) => googleAds?.enqueue(placement),
    offerReward,
  });
  return {
    async show(placement, started, signal) {
      if (!googleAds?.ready) return 'unfilled';
      try {
        return await provider.show(placement, started, signal);
      } finally {
        if (placement === 'rewarded') closeReward();
      }
    },
  };
}
