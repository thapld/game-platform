import { AD_COMPLETION_TIMEOUT_MS, REQUEST_TIMEOUT_MS, type AdError, type AdPlacement } from '@gp/protocol';

export type Placement = AdPlacement | 'preroll';
export type AdResult = AdError | undefined;
export interface AdProvider {
  show(placement: Placement, started: () => void, signal: AbortSignal): Promise<AdResult>;
}

export function createAdController({
  provider, fallback, cooldownMs = 180_000, now = Date.now, hasAdblock = () => false, onImpression,
  prerollEnabled = true, rewardedEnabled = true,
}: {
  provider: AdProvider;
  fallback?: AdProvider;
  cooldownMs?: number;
  now?: () => number;
  hasAdblock?: () => boolean;
  onImpression?: (placement: Placement) => void;
  prerollEnabled?: boolean;
  rewardedEnabled?: boolean;
}) {
  let lastAd = -Infinity;
  let active: AbortController | undefined;

  async function show(placement: Placement, onStarted: () => void): Promise<AdResult> {
    if ((placement === 'preroll' && !prerollEnabled) || (placement === 'rewarded' && !rewardedEnabled)) {
      return 'adsDisabled';
    }
    if (active || (placement === 'midgame' && now() - lastAd < cooldownMs)) return 'adCooldown';
    const controller = new AbortController();
    active = controller;
    let shown = false;
    function started() {
      if (shown || controller.signal.aborted) return;
      shown = true;
      if (placement !== 'preroll') lastAd = now();
      onStarted();
    }
    try {
      let result = await provider.show(placement, started, controller.signal);
      if (result === 'unfilled' && !shown && !controller.signal.aborted && fallback) {
        result = await fallback.show(placement, started, controller.signal);
      }
      if (result === undefined) onImpression?.(placement);
      return result;
    } catch {
      return 'other';
    } finally {
      if (shown && placement !== 'preroll') lastAd = now();
      active = undefined;
    }
  }

  return { show, hasAdblock, cancel: () => active?.abort() };
}

export type Overlay = (placement: Placement, signal: AbortSignal) => Promise<boolean>;

function overlayProvider(render: Overlay): AdProvider {
  return {
    async show(placement, started, signal) {
      if (signal.aborted) return 'other';
      started();
      return await render(placement, signal) ? undefined : 'other';
    },
  };
}

export const mockAdProvider = overlayProvider;
export const houseAdProvider = overlayProvider;

interface H5Placement {
  type: 'preroll' | 'next' | 'reward';
  name: string;
  beforeAd?: () => void;
  beforeReward?: (showAd: () => void) => void;
  adViewed?: () => void;
  adBreakDone: (info: { breakStatus: string }) => void;
}

export function h5AdProvider({
  enabled, adBreak, adConfig, offerReward,
}: {
  enabled: boolean;
  adBreak: (placement: H5Placement) => void;
  adConfig: (config: { preloadAdBreaks: 'on' }) => void;
  offerReward: (showAd: () => void) => void;
}): AdProvider {
  let configured = false;
  return {
    async show(placement, started, signal) {
      if (!enabled) return 'adsDisabled';
      if (signal.aborted) return 'other';
      if (!configured) {
        adConfig({ preloadAdBreaks: 'on' });
        configured = true;
      }
      return new Promise<AdResult>((resolve, reject) => {
        let finished = false;
        let viewed = false;
        let timeout = setTimeout(abort, placement === 'preroll' ? AD_COMPLETION_TIMEOUT_MS : REQUEST_TIMEOUT_MS - 1_000);
        function cleanup() {
          finished = true;
          clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
        }
        function finish(result: AdResult) {
          if (finished) return;
          cleanup();
          resolve(result);
        }
        function abort() {
          finish('other');
        }
        signal.addEventListener('abort', abort, { once: true });
        try {
          adBreak({
            type: placement === 'midgame' ? 'next' : placement === 'rewarded' ? 'reward' : 'preroll',
            name: placement,
            ...(placement !== 'preroll' && {
              beforeAd() {
                if (finished) return;
                clearTimeout(timeout);
                timeout = setTimeout(abort, AD_COMPLETION_TIMEOUT_MS - 1_000);
                started();
              },
            }),
            ...(placement === 'rewarded' && {
              beforeReward: (showAd: () => void) => offerReward(() => { if (!finished) showAd(); }),
              adViewed: () => { viewed = true; },
            }),
            adBreakDone({ breakStatus }) {
              if (placement === 'rewarded' && viewed) finish(undefined);
              else if (breakStatus === 'viewed' && placement !== 'rewarded') finish(undefined);
              else if (['noAdPreloaded', 'notReady', 'frequencyCapped'].includes(breakStatus)) finish('unfilled');
              else if (breakStatus === 'adsDisabled') finish('adsDisabled');
              else finish('other');
            },
          });
        } catch (error) {
          cleanup();
          reject(error);
        }
      });
    },
  };
}

export interface HouseCreative {
  title: { en: string; vi: string };
  imageUrl: string;
  slug: string;
}

export function portalHouseAdProvider(
  render: (placement: Placement, signal: AbortSignal, creative: HouseCreative) => Promise<boolean>,
  request = fetch,
): AdProvider {
  return {
    async show(placement, started, signal) {
      if (signal.aborted) return 'other';
      try {
        const response = await request('/api/catalog/house-ad', {
          signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
          cache: 'no-store',
        });
        if (!response.ok) return 'unfilled';
        const { ad } = await response.json() as { ad: HouseCreative | null };
        if (signal.aborted) return 'other';
        if (!ad || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(ad.slug)
          || typeof ad.title?.en !== 'string' || typeof ad.title.vi !== 'string'
          || typeof ad.imageUrl !== 'string') return 'unfilled';
        started();
        return await render(placement, signal, ad) ? undefined : 'other';
      } catch {
        return signal.aborted ? 'other' : 'unfilled';
      }
    },
  };
}
