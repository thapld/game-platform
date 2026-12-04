import { expect, test, vi } from 'vitest';
import { message } from '@gp/protocol';
import { acceptReady, createAdController, createHostBridge, createPortalAuth, portalHouseAdProvider } from '../src/index.js';

const origin = 'https://sample.games.example';
const source = { postMessage: vi.fn() };

test.each([
  ['null', source, message('sdk.ready', {})],
  ['https://sample.games.example.invalid', source, message('sdk.ready', {})],
  [origin, {}, message('sdk.ready', {})],
  [origin, source, { ...message('sdk.ready', {}), payload: { extra: true } }],
])('ignores an invalid ready message (%s)', (eventOrigin, eventSource, data) => {
  expect(acceptReady({ origin: eventOrigin, source: eventSource, data, ports: [] }, origin, source)).toBe(false);
});

test('transfers the channel once to the exact game origin', () => {
  const host = new EventTarget();
  const postMessage = vi.fn();
  const frame = { postMessage };
  const bridge = createHostBridge({
    host, frame: () => frame, gameOrigin: origin,
    ads: createAdController({ provider: { show: async () => undefined } }),
    systemInfo: { countryCode: 'ZZ', locale: 'en', device: 'desktop', applicationType: 'browser' },
  });
  try {
    const ready = { origin, source: frame, data: message('sdk.ready', {}), ports: [] };
    host.dispatchEvent(Object.assign(new Event('message'), ready));
    host.dispatchEvent(Object.assign(new Event('message'), ready));
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'sdk.handshake', id: ready.data.id }), origin, [expect.any(MessagePort)],
    );
  } finally {
    bridge.close();
    postMessage.mock.calls[0]?.[2][0].close();
  }
});

test('a completed rewarded ad starts the midgame cooldown', async () => {
  let time = 0;
  const ads = createAdController({ provider: { show: async (_, start) => { start(); return undefined; } }, now: () => time });
  expect(await ads.show('rewarded', () => undefined)).toBeUndefined();
  expect(await ads.show('midgame', () => undefined)).toBe('adCooldown');
  time = 180_000;
  expect(await ads.show('midgame', () => undefined)).toBeUndefined();
});

test('uses house ads for unfilled placements and reports a single start', async () => {
  const started = vi.fn();
  const controller = createAdController({
    provider: { show: async () => 'unfilled' },
    fallback: { show: async (_, notify) => { notify(); notify(); return undefined; } },
  });
  expect(await controller.show('midgame', started)).toBeUndefined();
  expect(started).toHaveBeenCalledOnce();
});


test('an unfilled primary provider fetches and displays an API house creative', async () => {
  const creative = { title: { en: 'New game', vi: 'Trò mới' }, imageUrl: '/cover.webp', slug: 'new-game' };
  const fetchCreative = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ad: creative }));
  const render = vi.fn(async () => true);
  const started = vi.fn();
  const ads = createAdController({
    provider: { show: async () => 'unfilled' },
    fallback: portalHouseAdProvider(render, fetchCreative),
  });
  expect(await ads.show('preroll', started)).toBeUndefined();
  expect(fetchCreative).toHaveBeenCalledWith('/api/catalog/house-ad', expect.objectContaining({ cache: 'no-store' }));
  expect(render).toHaveBeenCalledWith('preroll', expect.any(AbortSignal), creative);
  expect(started).toHaveBeenCalledTimes(1);
});

test('the game receives only the public identity from a portal session', async () => {
  const fetchSession = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
    user: { id: 'player-id', username: 'player', email: 'player@example.test', role: 'admin' },
  }));
  try {
    expect(await createPortalAuth('sample', () => false).getUser()).toEqual({ id: 'player-id', username: 'player' });
  } finally {
    fetchSession.mockRestore();
  }
});
