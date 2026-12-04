import { expect, test, vi } from 'vitest';
import { message, type AchievementItem } from '@gp/protocol';
import { createAdController, createHostBridge, respondToAchievements } from '../src/index.js';

const item: AchievementItem = {
  id: 'first-win',
  name: { en: 'First Win', vi: 'Chiến thắng đầu' },
  description: null,
  xp: 100,
  progress: 1,
  target: 1,
  unlocked: true,
  unlockedAt: '2026-12-04T00:00:00.000Z',
};

test('respondToAchievements returns safe defaults when achievements bridge is absent or rejects', async () => {
  const unlocked = await respondToAchievements(message('achievements.unlock', { id: 'first-win' }), undefined);
  expect(unlocked).toMatchObject({
    type: 'achievements.unlocked',
    payload: { id: 'first-win', unlocked: false, newlyUnlocked: false, xpAwarded: 0, achievement: null },
  });

  const progressed = await respondToAchievements(message('achievements.progress', { id: 'combo', value: 5 }), {
    unlock: async () => { throw new Error('boom'); },
    progress: async () => { throw new Error('boom'); },
    list: async () => { throw new Error('boom'); },
  });
  expect(progressed).toMatchObject({
    type: 'achievements.progressed',
    payload: { id: 'combo', progress: 0, unlocked: false, newlyUnlocked: false, xpAwarded: 0, achievement: null },
  });

  const listed = await respondToAchievements(message('achievements.list', {}), undefined);
  expect(listed).toMatchObject({ type: 'achievements.listed', payload: { achievements: [] } });
});

test('host bridge forwards achievement calls over the transferred MessageChannel port', async () => {
  const host = new EventTarget();
  const origin = 'https://sample.games.example';
  let transferredPort!: MessagePort;
  const frame = {
    postMessage(_data: unknown, _targetOrigin: string, transfer?: Transferable[]) {
      transferredPort = transfer?.[0] as MessagePort;
    },
  };
  const unlock = vi.fn(async (id: string) => ({
    id,
    unlocked: true,
    newlyUnlocked: true,
    xpAwarded: 100,
    achievement: item,
  }));
  const progress = vi.fn(async (id: string, value: number) => ({
    id,
    progress: value,
    unlocked: false,
    newlyUnlocked: false,
    xpAwarded: 0,
    achievement: null,
  }));
  const list = vi.fn(async () => [item]);

  const bridge = createHostBridge({
    host,
    frame: () => frame,
    gameOrigin: origin,
    ads: createAdController({ provider: { show: async () => undefined } }),
    systemInfo: { countryCode: 'ZZ', locale: 'en', device: 'desktop', applicationType: 'browser' },
    achievements: { unlock, progress, list },
  });

  try {
    host.dispatchEvent(Object.assign(new Event('message'), {
      origin,
      source: frame,
      data: message('sdk.ready', {}),
      ports: [],
    }));
    const replies: unknown[] = [];
    transferredPort.onmessage = ({ data }) => replies.push(data);

    transferredPort.postMessage(message('sdk.init', {}));
    await vi.waitFor(() => expect(replies).toHaveLength(1));

    transferredPort.postMessage(message('achievements.unlock', { id: 'first-win' }));
    transferredPort.postMessage(message('achievements.progress', { id: 'combo', value: 8 }));
    transferredPort.postMessage(message('achievements.list', {}));

    await vi.waitFor(() => expect(replies).toHaveLength(4));
    expect(unlock).toHaveBeenCalledWith('first-win');
    expect(progress).toHaveBeenCalledWith('combo', 8);
    expect(list).toHaveBeenCalledOnce();
    expect(replies[1]).toMatchObject({ type: 'achievements.unlocked', payload: { id: 'first-win', xpAwarded: 100 } });
    expect(replies[2]).toMatchObject({ type: 'achievements.progressed', payload: { id: 'combo', progress: 8 } });
    expect(replies[3]).toMatchObject({ type: 'achievements.listed', payload: { achievements: [item] } });
  } finally {
    bridge.close();
    transferredPort?.close();
  }
});
