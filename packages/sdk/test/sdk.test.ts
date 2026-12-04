import { expect, test, vi } from 'vitest';
import { gameMessage, message } from '@gp/protocol';
import { createSdk, createRpc } from '../src/index.js';

test('local mode simulates ad errors without contacting a parent', async () => {
  const sdk = createSdk({ url: new URL('http://localhost/?ad_error=unfilled'), locale: 'en', host: new EventTarget() });
  await sdk.init();
  expect(sdk.environment).toBe('local');
  const adError = vi.fn();
  await sdk.ad.requestAd('rewarded', { adError });
  expect(adError).toHaveBeenCalledExactlyOnceWith('unfilled');
});

test('disabled SDK rejects initialization and module calls', async () => {
  const sdk = createSdk({ url: new URL('https://game.example'), locale: 'en', host: new EventTarget() });
  await expect(sdk.init()).rejects.toThrow('disabled');
  expect(() => sdk.game.loadingStart()).toThrow('disabled');
  expect(() => sdk.game.settings).toThrow('disabled');
  await expect(sdk.ad.hasAdblock()).rejects.toThrow('disabled');
});

test('RPC pairs responses by id and times out when only unrelated responses arrive', async () => {
  const channel = new MessageChannel();
  const rpc = createRpc(channel.port1, 100);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let sawLoadingStop!: () => void;
    const loadingStopHandled = new Promise<void>((resolve) => { sawLoadingStop = resolve; });
    channel.port2.onmessage = ({ data }) => {
      channel.port2.postMessage(message('game.ack', {}));
      if (data.payload.event === 'loadingStart') channel.port2.postMessage(message('game.ack', {}, data.id));
      if (data.payload.event === 'loadingStop') sawLoadingStop();
    };
    await expect(rpc.request(message('game.event', { event: 'loadingStart' }), 'game.ack')).resolves.toEqual({});
    const timedOut = rpc.request(message('game.event', { event: 'loadingStop' }), 'game.ack').catch((error: unknown) => error);
    await loadingStopHandled;
    await new Promise<void>((resolve) => setImmediate(resolve));
    vi.advanceTimersByTime(100);
    await expect(timedOut).resolves.toMatchObject({ message: expect.stringContaining('timed out') });
  } finally {
    vi.useRealTimers();
    rpc.close();
    channel.port2.close();
  }
});

test('accepts a matching portal handshake and receives settings updates', async () => {
  const host = new EventTarget();
  const channel = new MessageChannel();
  const trustedOrigin = 'https://portal.example';
  const settingsChanged = vi.fn();
  const parent = {
    postMessage(data: unknown, origin: string) {      const ready = gameMessage.parse(data);
      expect(origin).toBe(trustedOrigin);
      host.dispatchEvent(Object.assign(new Event('message'), {
        origin: trustedOrigin, source: parent, data: message('sdk.handshake', {}, ready.id), ports: [channel.port1],
      }));
    },
  };
  const info = { countryCode: 'VN', locale: 'vi', device: 'desktop', applicationType: 'browser' } as const;
  channel.port2.onmessage = ({ data }) => {
    channel.port2.postMessage(message('sdk.initialized', { systemInfo: info, settings: { muteAudio: false } }, data.id));
  };
  try {
    const sdk = createSdk({ host, parent, portalOrigin: trustedOrigin, url: new URL('https://game.example'), locale: 'en' });
    await sdk.init();
    expect(sdk.environment).toBe('portal');
    expect(sdk.systemInfo).toEqual(info);
    const unsubscribe = sdk.game.addSettingsChangeListener(settingsChanged);
    channel.port2.postMessage(message('settings.changed', { muteAudio: true }));
    await vi.waitFor(() => expect(settingsChanged).toHaveBeenCalledExactlyOnceWith({ muteAudio: true, disableChat: false }));
    expect(sdk.game.settings).toEqual({ muteAudio: true, disableChat: false });
    unsubscribe();
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test('an acknowledged ad can finish after the request deadline', async () => {
  const channel = new MessageChannel();
  const rpc = createRpc(channel.port1);
  const request = message('ad.request', { placement: 'rewarded' });
  vi.useFakeTimers();
  try {
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
    const result = rpc.request(request, 'ad.finished', notifyStarted);
    // Attach the rejection handler before advancing the clock.
    const outcome = result.catch((error: unknown) => error);
    channel.port2.postMessage(message('ad.started', {}, request.id));
    await started;
    vi.advanceTimersByTime(30_000);
    channel.port2.postMessage(message('ad.finished', {}, request.id));
    expect(await outcome).toEqual({});
  } finally {
    vi.useRealTimers();
    rpc.close();
    channel.port2.close();
  }
});
