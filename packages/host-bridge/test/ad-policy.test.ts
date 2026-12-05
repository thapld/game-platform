import { expect, test, vi } from 'vitest';
import { message } from '@gp/protocol';
import { createAdController, createHostBridge, mockAdProvider, type AdProvider } from '../src/index.js';

test('prerollEnabled=false skips preroll before calling provider, fallback, started, or impression', async () => {
  const provider: AdProvider = { show: vi.fn(async () => undefined) };
  const fallback: AdProvider = { show: vi.fn(async () => undefined) };
  const onImpression = vi.fn();
  const onStarted = vi.fn();
  const controller = createAdController({
    provider,
    fallback,
    onImpression,
    prerollEnabled: false,
  });

  expect(await controller.show('preroll', onStarted)).toBe('adsDisabled');
  expect(provider.show).not.toHaveBeenCalled();
  expect(fallback.show).not.toHaveBeenCalled();
  expect(onStarted).not.toHaveBeenCalled();
  expect(onImpression).not.toHaveBeenCalled();
});

test('rewardedEnabled=false returns adsDisabled before provider/fallback and does not consume midgame cooldown', async () => {
  let currentTime = 1_000;
  const provider: AdProvider = {
    show: vi.fn(async (_placement, started) => {
      started();
      return undefined;
    }),
  };
  const fallback: AdProvider = { show: vi.fn(async () => undefined) };
  const onImpression = vi.fn();
  const onStarted = vi.fn();
  const controller = createAdController({
    provider,
    fallback,
    cooldownMs: 60_000,
    now: () => currentTime,
    onImpression,
    prerollEnabled: false,
    rewardedEnabled: false,
  });

  expect(await controller.show('rewarded', onStarted)).toBe('adsDisabled');
  expect(provider.show).not.toHaveBeenCalled();
  expect(fallback.show).not.toHaveBeenCalled();
  expect(onStarted).not.toHaveBeenCalled();
  expect(onImpression).not.toHaveBeenCalled();

  // Midgame still runs and is not blocked by the disabled rewarded attempt.
  expect(await controller.show('midgame', onStarted)).toBeUndefined();
  expect(provider.show).toHaveBeenCalledTimes(1);
  expect(onStarted).toHaveBeenCalledTimes(1);
  expect(onImpression).toHaveBeenCalledWith('midgame');

  // Cooldown applies normally to midgame.
  currentTime += 10_000;
  expect(await controller.show('midgame', onStarted)).toBe('adCooldown');
  // Disabled rewarded does not return adCooldown even during midgame cooldown.
  expect(await controller.show('rewarded', onStarted)).toBe('adsDisabled');
});

test('createHostBridge returns adsDisabled for disabled rewarded ads even with mockAdProvider', async () => {
  const origin = 'https://g-sample.games.example';
  const host = new EventTarget();
  let transferredPort!: MessagePort;
  const frame = {
    postMessage(_data: unknown, _targetOrigin: string, transfer?: Transferable[]) {
      transferredPort = transfer?.[0] as MessagePort;
    },
  };
  const overlay = vi.fn(async () => true);
  const onImpression = vi.fn();
  const bridge = createHostBridge({
    host,
    frame: () => frame,
    gameOrigin: origin,
    systemInfo: { locale: 'en', countryCode: 'ZZ', device: 'desktop', applicationType: 'browser' },
    ads: createAdController({
      provider: mockAdProvider(overlay),
      rewardedEnabled: false,
      onImpression,
    }),
  });

  try {
    host.dispatchEvent(Object.assign(new Event('message'), {
      origin,
      source: frame,
      data: message('sdk.ready', {}),
      ports: [],
    }));
    const received: Array<{ id?: string; type: string; payload?: Record<string, unknown> }> = [];
    transferredPort.onmessage = ({ data }) => {
      received.push(data as { id?: string; type: string; payload?: Record<string, unknown> });
    };

    const initMsg = message('sdk.init', {});
    transferredPort.postMessage(initMsg);
    await vi.waitFor(() => expect(received.some((msg) => msg.type === 'sdk.initialized')).toBe(true));

    const rewardedReq = message('ad.request', { placement: 'rewarded' });
    transferredPort.postMessage(rewardedReq);
    await vi.waitFor(() => expect(received.some((msg) => msg.type === 'ad.error')).toBe(true));

    expect(received.filter((msg) => msg.type.startsWith('ad.'))).toMatchObject([
      { id: rewardedReq.id, type: 'ad.error', payload: { code: 'adsDisabled' } },
    ]);
    expect(overlay).not.toHaveBeenCalled();
    expect(onImpression).not.toHaveBeenCalled();

    const midgameReq = message('ad.request', { placement: 'midgame' });
    transferredPort.postMessage(midgameReq);
    await vi.waitFor(() => expect(received.some((msg) => msg.type === 'ad.finished')).toBe(true));
    expect(overlay).toHaveBeenCalledTimes(1);
    expect(onImpression).toHaveBeenCalledWith('midgame');
  } finally {
    transferredPort?.close();
    bridge.close();
  }
});
