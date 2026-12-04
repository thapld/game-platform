import { expect, test, vi } from 'vitest';
import { createAdController, h5AdProvider } from '../src/index.js';

test('H5 only grants the rewarded result when Google reports a completed view', async () => {
  let viewed = false;
  const config = vi.fn();
  const started = vi.fn();
  const provider = h5AdProvider({
    enabled: true,
    adConfig: config,
    offerReward: (confirm) => confirm(),
    adBreak(placement) {
      placement.beforeReward?.(() => {
        placement.beforeAd?.();
        if (viewed) placement.adViewed?.();
        placement.adBreakDone({ breakStatus: viewed ? 'viewed' : 'dismissed' });
      });
    },
  });
  const { signal } = new AbortController();
  expect(await provider.show('rewarded', started, signal)).toBe('other');
  viewed = true;
  expect(await provider.show('rewarded', started, signal)).toBeUndefined();
  expect(config).toHaveBeenCalledOnce();
  expect(started).toHaveBeenCalledTimes(2);
});

test('createAdController fires onImpression only when an H5 or fallback ad is actually viewed', async () => {
  let breakStatus = 'noAdPreloaded';
  const onImpression = vi.fn();
  const h5 = h5AdProvider({
    enabled: true,
    adConfig: vi.fn(),
    offerReward: (confirm) => confirm(),
    adBreak(placement) {
      if (breakStatus === 'viewed') placement.beforeAd?.();
      placement.adBreakDone({ breakStatus });
    },
  });
  const controller = createAdController({ provider: h5, cooldownMs: 0, onImpression });

  expect(await controller.show('midgame', vi.fn())).toBe('unfilled');
  expect(onImpression).not.toHaveBeenCalled();

  breakStatus = 'dismissed';
  expect(await controller.show('midgame', vi.fn())).toBe('other');
  expect(onImpression).not.toHaveBeenCalled();

  breakStatus = 'viewed';
  expect(await controller.show('midgame', vi.fn())).toBeUndefined();
  expect(onImpression).toHaveBeenCalledOnce();
  expect(onImpression).toHaveBeenCalledWith('midgame');
});
