import { expect, test, vi } from 'vitest';
import { gameMessage, hostMessage, message, type AchievementItem } from '@gp/protocol';
import { createSdk } from '../src/index.js';

const sampleAchievement: AchievementItem = {
  id: 'first-drift',
  name: { en: 'Drift Master', vi: 'Bậc thầy Drift' },
  description: { en: 'Finish 10 laps', vi: 'Hoàn thành 10 vòng đua' },
  xp: 250,
  progress: 1,
  target: 1,
  unlocked: true,
  unlockedAt: '2026-12-04T00:00:00.000Z',
};

test('protocol round-trips achievement messages and rejects malformed payloads', () => {
  const outbound = [
    message('achievements.unlock', { id: 'first-drift' }),
    message('achievements.progress', { id: 'combo-20', value: 15 }),
    message('achievements.list', {}),
  ];
  const inbound = [
    message('achievements.unlocked', {
      id: 'first-drift',
      unlocked: true,
      newlyUnlocked: true,
      xpAwarded: 250,
      achievement: sampleAchievement,
    }),
    message('achievements.progressed', {
      id: 'combo-20',
      progress: 15,
      unlocked: false,
      newlyUnlocked: false,
      xpAwarded: 0,
      achievement: { ...sampleAchievement, id: 'combo-20', progress: 15, target: 20, unlocked: false, unlockedAt: null },
    }),
    message('achievements.listed', { achievements: [sampleAchievement] }),
  ];

  for (const item of outbound) expect(gameMessage.parse(structuredClone(item))).toEqual(item);
  for (const item of inbound) expect(hostMessage.parse(structuredClone(item))).toEqual(item);

  expect(gameMessage.safeParse(message('achievements.progress', { id: 'combo', value: -1 })).success).toBe(false);
  expect(gameMessage.safeParse(message('achievements.unlock', { id: 'bad id!' })).success).toBe(false);
});

test('disabled SDK throws on achievement calls', async () => {
  const sdk = createSdk({ url: new URL('https://game.example'), locale: 'en', host: new EventTarget() });
  await expect(sdk.achievements.unlock('first-drift')).rejects.toThrow('disabled');
  await expect(sdk.achievements.progress('combo', 5)).rejects.toThrow('disabled');
  await expect(sdk.achievements.list()).rejects.toThrow('disabled');
});

test('local mode tracks achievements idempotently and enforces monotonic progress', async () => {
  const reported: string[] = [];
  const sdk = createSdk({
    url: new URL('http://localhost'),
    locale: 'en',
    host: new EventTarget(),
    report: (event) => reported.push(event),
  });
  await sdk.init();
  expect(await sdk.achievements.list()).toEqual([]);

  const first = await sdk.achievements.unlock('first-drift');
  expect(first).toMatchObject({ id: 'first-drift', unlocked: true, newlyUnlocked: true, xpAwarded: 50 });

  const duplicate = await sdk.achievements.unlock('first-drift');
  expect(duplicate).toMatchObject({ id: 'first-drift', unlocked: true, newlyUnlocked: false, xpAwarded: 0 });

  const step1 = await sdk.achievements.progress('combo', 15);
  expect(step1).toMatchObject({ id: 'combo', progress: 15, unlocked: false, xpAwarded: 0 });

  const regression = await sdk.achievements.progress('combo', 4);
  expect(regression.progress).toBe(15);

  const list = await sdk.achievements.list();
  expect(list.map((item) => item.id)).toEqual(['first-drift', 'combo']);
  expect(reported).toContain('achievements.unlock (first-drift)');
  expect(reported).toContain('achievements.progress (combo=15)');

  await expect(sdk.achievements.unlock('invalid id')).rejects.toThrow('Invalid achievement ID');
  await expect(sdk.achievements.progress('combo', -2)).rejects.toThrow('Invalid achievement progress');
});

test('portal mode sends unlock, progress, and list requests over MessageChannel', async () => {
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
  const received = vi.fn();

  channel.port2.onmessage = ({ data }) => {
    const req = gameMessage.parse(data);
    received(req.type);
    if (req.type === 'sdk.init') {
      channel.port2.postMessage(message('sdk.initialized', {
        systemInfo: info,
        settings: { muteAudio: false },
        userAccountAvailable: true,
      }, req.id));
    } else if (req.type === 'achievements.unlock') {
      channel.port2.postMessage(message('achievements.unlocked', {
        id: req.payload.id,
        unlocked: true,
        newlyUnlocked: true,
        xpAwarded: 250,
        achievement: sampleAchievement,
      }, req.id));
    } else if (req.type === 'achievements.progress') {
      channel.port2.postMessage(message('achievements.progressed', {
        id: req.payload.id,
        progress: req.payload.value,
        unlocked: false,
        newlyUnlocked: false,
        xpAwarded: 0,
        achievement: null,
      }, req.id));
    } else if (req.type === 'achievements.list') {
      channel.port2.postMessage(message('achievements.listed', { achievements: [sampleAchievement] }, req.id));
    }
  };

  try {
    const sdk = createSdk({
      host,
      parent,
      portalOrigin: trustedOrigin,
      url: new URL('https://game.example'),
      locale: 'en',
    });
    await sdk.init();
    expect(sdk.environment).toBe('portal');

    const unlocked = await sdk.achievements.unlock('first-drift');
    expect(unlocked).toMatchObject({ id: 'first-drift', unlocked: true, newlyUnlocked: true, xpAwarded: 250 });

    const progressed = await sdk.achievements.progress('combo-20', 12);
    expect(progressed).toMatchObject({ id: 'combo-20', progress: 12, unlocked: false });

    const listed = await sdk.achievements.list();
    expect(listed).toEqual([sampleAchievement]);
    expect(received).toHaveBeenCalledWith('achievements.unlock');
    expect(received).toHaveBeenCalledWith('achievements.progress');
    expect(received).toHaveBeenCalledWith('achievements.list');
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});
