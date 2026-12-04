import { expect, test, vi } from 'vitest';
import { gameMessage, message } from '@gp/protocol';
import { createSdk } from '../src/index.js';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    get length() { return map.size; },
  };
}

function connectPortalSdk(storage = memoryStorage()) {
  const host = new EventTarget();
  const channel = new MessageChannel();
  const trustedOrigin = 'https://portal.example';
  const parent = {
    postMessage(data: unknown, origin: string) {
      const ready = gameMessage.parse(data);
      expect(origin).toBe(trustedOrigin);
      host.dispatchEvent(Object.assign(new Event('message'), {
        origin: trustedOrigin,
        source: parent,
        data: message('sdk.handshake', {}, ready.id),
        ports: [channel.port1],
      }));
    },
  };
  const info = { countryCode: 'VN', locale: 'vi', device: 'desktop', applicationType: 'browser' } as const;
  const sdk = createSdk({
    host,
    parent,
    portalOrigin: trustedOrigin,
    url: new URL('https://game.example'),
    locale: 'en',
    storage,
  });
  return { sdk, channel, info, storage };
}

test('disabled SDK throws on all data, leaderboard, and banner calls', async () => {
  const sdk = createSdk({ url: new URL('https://game.example'), locale: 'en', host: new EventTarget() });
  await expect(sdk.data.getItem('save')).rejects.toThrow('disabled');
  await expect(sdk.data.setItem('save', '1')).rejects.toThrow('disabled');
  await expect(sdk.data.removeItem('save')).rejects.toThrow('disabled');
  await expect(sdk.data.clear()).rejects.toThrow('disabled');
  await expect(sdk.leaderboard.submitScore('high', 100)).rejects.toThrow('disabled');
  await expect(sdk.leaderboard.getTop('high')).rejects.toThrow('disabled');
  await expect(sdk.leaderboard.getAround('high')).rejects.toThrow('disabled');
  await expect(sdk.banner.requestBanner({ id: 'b1', width: 300, height: 250 })).rejects.toThrow('disabled');
  await expect(sdk.banner.clearBanner('b1')).rejects.toThrow('disabled');
  await expect(sdk.banner.clearAllBanners()).rejects.toThrow('disabled');
});

test('local mode persists data in storage, simulates leaderboard, and validates banner sizes/state', async () => {
  const storage = memoryStorage();
  const report = vi.fn();
  const sdk = createSdk({ url: new URL('http://localhost'), locale: 'en', host: new EventTarget(), storage, report });
  await sdk.init();

  // Data CRUD in localStorage
  expect(await sdk.data.getItem('level')).toBeNull();
  await sdk.data.setItem('level', '5');
  await sdk.data.setItem('coins', '120');
  expect(await sdk.data.getItem('level')).toBe('5');
  await sdk.data.removeItem('level');
  expect(await sdk.data.getItem('level')).toBeNull();
  expect(await sdk.data.getItem('coins')).toBe('120');
  await sdk.data.clear();
  expect(await sdk.data.getItem('coins')).toBeNull();
  await expect(sdk.data.setItem('huge', 'x'.repeat(1_048_576))).rejects.toThrow('1 MB');

  // Leaderboard in local mode
  const submitted = await sdk.leaderboard.submitScore('high', 250);
  expect(submitted).toEqual({ rank: 1, userId: 'local-player', username: 'local-player', score: 250 });
  expect(await sdk.leaderboard.getTop('high', { limit: 5 })).toEqual([submitted]);
  expect(await sdk.leaderboard.getAround('high')).toEqual([submitted]);

  // Banner standard sizes only
  for (const [width, height] of [[300, 250], [728, 90], [320, 50], [300, 600]] as const) {
    await sdk.banner.requestBanner({ id: `b-${width}`, width, height, x: 0, y: 0 });
  }
  await expect(sdk.banner.requestBanner({ id: 'bad', width: 400, height: 300 })).rejects.toThrow('Unsupported banner');
  await expect(sdk.banner.requestBanner({ id: 'bad2', width: 300, height: 251 })).rejects.toThrow('Unsupported banner');

  // Gameplay state guard
  await sdk.game.gameplayStart();
  await expect(sdk.banner.requestBanner({ id: 'during-play', width: 300, height: 250 })).rejects.toThrow('gameplay is stopped');
  await sdk.game.gameplayStop();
  await sdk.banner.requestBanner({ id: 'after-stop', width: 320, height: 50 });
  await sdk.banner.clearBanner('after-stop');
  await sdk.banner.clearAllBanners();
});

test('portal mode syncs data when signed in, falls back to localStorage for guests, and forwards leaderboard & banner RPCs', async () => {
  const storage = memoryStorage();
  const { sdk, channel, info } = connectPortalSdk(storage);
  let signedIn = true;
  const cloud = new Map<string, string>();
  let gameplayActive = false;
  const activeBanners = new Set<string>();

  channel.port2.onmessage = ({ data }) => {
    const req = gameMessage.parse(data);
    switch (req.type) {
      case 'sdk.init':
        channel.port2.postMessage(message('sdk.initialized', {
          systemInfo: info, settings: { muteAudio: false }, userAccountAvailable: true,
        }, req.id));
        break;
      case 'game.event':
        if (req.payload.event === 'gameplayStart') gameplayActive = true;
        if (req.payload.event === 'gameplayStop') gameplayActive = false;
        channel.port2.postMessage(message('game.ack', {}, req.id));
        break;
      case 'data.get':
        channel.port2.postMessage(message('data.value', {
          synced: signedIn,
          value: signedIn ? (cloud.get(req.payload.key) ?? null) : null,
        }, req.id));
        break;
      case 'data.set':
        if (!signedIn) {
          channel.port2.postMessage(message('data.ack', { synced: false }, req.id));
        } else if (req.payload.value.length > 100) {
          channel.port2.postMessage(message('data.ack', { synced: true, error: 'limitExceeded' }, req.id));
        } else {
          cloud.set(req.payload.key, req.payload.value);
          channel.port2.postMessage(message('data.ack', { synced: true }, req.id));
        }
        break;
      case 'data.remove':
        if (signedIn) cloud.delete(req.payload.key);
        channel.port2.postMessage(message('data.ack', { synced: signedIn }, req.id));
        break;
      case 'data.clear':
        if (signedIn) cloud.clear();
        channel.port2.postMessage(message('data.ack', { synced: signedIn }, req.id));
        break;
      case 'leaderboard.submit':
        if (req.payload.score > 1000) {
          channel.port2.postMessage(message('leaderboard.submitted', { entry: null, error: 'outOfRange' }, req.id));
        } else {
          channel.port2.postMessage(message('leaderboard.submitted', {
            entry: { rank: 1, userId: 'u1', username: 'alice', score: req.payload.score },
          }, req.id));
        }
        break;
      case 'leaderboard.top':
      case 'leaderboard.around':
        channel.port2.postMessage(message('leaderboard.entries', {
          entries: [{ rank: 1, userId: 'u1', username: 'alice', score: 888 }],
        }, req.id));
        break;
      case 'banner.request':
        if (gameplayActive) {
          channel.port2.postMessage(message('banner.result', { shown: false, reason: 'gameplayActive' }, req.id));
        } else {
          activeBanners.add(req.payload.id);
          channel.port2.postMessage(message('banner.result', { shown: true }, req.id));
        }
        break;
      case 'banner.clear':
        activeBanners.delete(req.payload.id);
        channel.port2.postMessage(message('banner.cleared', {}, req.id));
        break;
      case 'banner.clearAll':
        activeBanners.clear();
        channel.port2.postMessage(message('banner.cleared', {}, req.id));
        break;
    }
  };

  try {
    await sdk.init();
    expect(sdk.environment).toBe('portal');

    // Signed-in cloud save uses bridge, not localStorage
    await sdk.data.setItem('slot1', 'cloud-save');
    expect(cloud.get('slot1')).toBe('cloud-save');
    expect(storage.map.size).toBe(0);
    expect(await sdk.data.getItem('slot1')).toBe('cloud-save');
    await expect(sdk.data.setItem('too-big', 'x'.repeat(101))).rejects.toThrow('1 MB');
    await sdk.data.removeItem('slot1');
    expect(cloud.has('slot1')).toBe(false);

    // Guest mode falls back to localStorage
    signedIn = false;
    await sdk.data.setItem('slot1', 'guest-save');
    expect(storage.getItem('gp:data:slot1')).toBe('guest-save');
    expect(await sdk.data.getItem('slot1')).toBe('guest-save');
    await sdk.data.clear();
    expect(storage.map.size).toBe(0);

    // Leaderboard RPCs
    expect(await sdk.leaderboard.submitScore('high', 888)).toEqual({
      rank: 1, userId: 'u1', username: 'alice', score: 888,
    });
    await expect(sdk.leaderboard.submitScore('high', 5000)).rejects.toThrow('out of allowed range');
    expect(await sdk.leaderboard.getTop('high', { limit: 5 })).toHaveLength(1);
    expect(await sdk.leaderboard.getAround('high')).toHaveLength(1);

    // Banner RPCs
    await sdk.banner.requestBanner({ id: 'top-ad', width: 728, height: 90 });
    expect(activeBanners.has('top-ad')).toBe(true);
    await sdk.game.gameplayStart();
    await expect(sdk.banner.requestBanner({ id: 'mid-ad', width: 300, height: 250 })).rejects.toThrow('gameplay is stopped');
    await sdk.game.gameplayStop();
    await sdk.banner.clearBanner('top-ad');
    expect(activeBanners.size).toBe(0);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});
