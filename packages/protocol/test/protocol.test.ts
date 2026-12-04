import { expect, test } from 'vitest';
import { gameMessage, hostMessage, message, systemInfo } from '../src/index.js';

test('round-trips each S1 message', () => {
  const info = { countryCode: 'VN', locale: 'vi', device: 'desktop', applicationType: 'browser' } as const;
  expect(systemInfo.parse(info)).toEqual(info);
  const requests = [
    message('sdk.ready', {}), message('sdk.init', {}),
    ...(['loadingStart', 'loadingStop', 'gameplayStart', 'gameplayStop', 'happytime', 'heartbeat'] as const)
      .map((event) => message('game.event', { event })),
    message('ad.request', { placement: 'rewarded' }), message('ad.hasAdblock', {}),
  ];
  const replies = [
    message('sdk.handshake', {}), message('sdk.initialized', { systemInfo: info, settings: { muteAudio: false } }),
    message('game.ack', {}), message('ad.started', {}), message('ad.finished', {}),
    message('ad.error', { code: 'unfilled' }), message('ad.adblock', { detected: false }),
    message('settings.changed', { muteAudio: true }),
  ];
  for (const request of requests) expect(gameMessage.parse(structuredClone(request))).toEqual(request);
  for (const reply of replies) expect(hostMessage.parse(structuredClone(reply))).toEqual(reply);
});

test('rejects malformed payloads and messages in the wrong direction', () => {
  expect(gameMessage.safeParse({ ...message('ad.request', { placement: 'midgame' }), payload: { placement: 'unknown' } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...message('sdk.ready', {}), payload: { extra: true } }).success).toBe(false);
  expect(hostMessage.safeParse(message('sdk.ready', {})).success).toBe(false);
  expect(hostMessage.safeParse({ ...message('sdk.handshake', {}), v: 2 }).success).toBe(false);
});

test('round-trips S3, S6, and S7 messages and rejects invalid payloads', () => {
  const user = { id: 'u1', username: 'player_1' };
  const achievement = {
    id: 'first-win',
    name: { en: 'First Win', vi: 'Thắng đầu' },
    description: { en: 'Win once', vi: 'Thắng một lần' },
    xp: 100,
    progress: 1,
    target: 1,
    unlocked: true,
    unlockedAt: '2026-12-04T00:00:00.000Z',
  };
  const entry = { rank: 1, userId: 'u1', username: 'player_1', name: 'Player One', score: 420 };

  const requests = [
    message('user.get', {}),
    message('user.prompt', {}),
    message('user.token', {}),
    message('achievements.unlock', { id: 'first-win' }),
    message('achievements.progress', { id: 'combo-20', value: 15 }),
    message('achievements.list', {}),
    message('data.get', { key: 'checkpoint' }),
    message('data.set', { key: 'checkpoint', value: 'stage-3' }),
    message('data.remove', { key: 'checkpoint' }),
    message('data.clear', {}),
    message('leaderboard.submit', { boardId: 'high', score: 420 }),
    message('leaderboard.top', { boardId: 'high', limit: 10 }),
    message('leaderboard.around', { boardId: 'high' }),
    message('banner.request', { id: 'top-ad', width: 320, height: 50, x: 0, y: 0 }),
    message('banner.clear', { id: 'top-ad' }),
    message('banner.clearAll', {}),
  ];
  const replies = [
    message('user.current', { user }),
    message('user.prompted', { opened: true }),
    message('user.issued', { token: 'jwt.token.here' }),
    message('auth.changed', { user: null }),
    message('achievements.unlocked', { id: 'first-win', unlocked: true, newlyUnlocked: true, xpAwarded: 100, achievement }),
    message('achievements.progressed', { id: 'combo-20', progress: 15, unlocked: false, newlyUnlocked: false, xpAwarded: 0, achievement: null }),
    message('achievements.listed', { achievements: [achievement] }),
    message('data.value', { value: 'stage-3', synced: true }),
    message('data.ack', { synced: true }),
    message('leaderboard.submitted', { entry }),
    message('leaderboard.entries', { entries: [entry] }),
    message('banner.result', { shown: true }),
    message('banner.cleared', {}),
  ];

  for (const request of requests) expect(gameMessage.parse(structuredClone(request))).toEqual(request);
  for (const reply of replies) expect(hostMessage.parse(structuredClone(reply))).toEqual(reply);

  expect(gameMessage.safeParse(message('banner.request', { id: 'bad', width: 999, height: 999 })).success).toBe(false);
  expect(gameMessage.safeParse(message('achievements.progress', { id: 'a', value: -1 })).success).toBe(false);
  expect(gameMessage.safeParse(message('data.get', { key: '' })).success).toBe(false);
  expect(gameMessage.safeParse(message('leaderboard.top', { boardId: 'high', limit: 101 })).success).toBe(false);
  expect(hostMessage.safeParse(message('achievements.unlocked', {
    id: 'a', unlocked: true, newlyUnlocked: true, xpAwarded: -5, achievement: null,
  })).success).toBe(false);
  expect(hostMessage.safeParse(message('user.current', { user: { id: 'u1', username: 'p' } })).success).toBe(true);
  expect(hostMessage.safeParse({ ...message('banner.cleared', {}), payload: { extra: 1 } }).success).toBe(false);
});

test('round-trips T5 account link, settings, error, and launch messages', () => {
  const report = {
    kind: 'error', message: 'boom', source: 'https://g-1.games.example/main.js', line: 12, col: 4, stack: 'Error: boom\n    at main.js:12:4',
  } as const;
  const requests = [
    message('user.linkPrompt', {}),
    message('game.error', report),
    message('game.error', { kind: 'unhandledrejection', message: 'rejected' }),
    message('game.launch', { ms: 0 }),
    message('game.launch', { ms: 3_600_000 }),
  ];
  const replies = [
    message('user.linkResult', { response: 'yes' }),
    message('user.linkResult', { response: 'no' }),
    message('settings.changed', { muteAudio: false, disableChat: true }),
    message('sdk.initialized', {
      systemInfo: { countryCode: 'VN', locale: 'vi', device: 'mobile', applicationType: 'browser' },
      settings: { muteAudio: true, disableChat: false },
    }),
  ];
  for (const request of requests) expect(gameMessage.parse(structuredClone(request))).toEqual(request);
  for (const reply of replies) expect(hostMessage.parse(structuredClone(reply))).toEqual(reply);
});

test('rejects malformed T5 messages and wrong directions', () => {
  // user.linkPrompt
  expect(gameMessage.safeParse({ ...message('user.linkPrompt', {}), payload: { force: true } }).success).toBe(false);
  expect(hostMessage.safeParse(message('user.linkPrompt', {})).success).toBe(false);
  // user.linkResult
  expect(hostMessage.safeParse({ ...message('user.linkResult', { response: 'yes' }), payload: { response: 'maybe' } }).success).toBe(false);
  expect(hostMessage.safeParse({ ...message('user.linkResult', { response: 'yes' }), payload: {} }).success).toBe(false);
  expect(gameMessage.safeParse(message('user.linkResult', { response: 'yes' })).success).toBe(false);
  // settings.disableChat
  expect(hostMessage.safeParse({
    ...message('settings.changed', { muteAudio: false }), payload: { muteAudio: false, disableChat: 'yes' },
  }).success).toBe(false);
  // game.error
  const error = message('game.error', { kind: 'error', message: 'boom' });
  expect(gameMessage.safeParse({ ...error, payload: { kind: 'warning', message: 'boom' } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...error, payload: { kind: 'error', message: 'x'.repeat(501) } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...error, payload: { kind: 'error', message: 'boom', stack: 'x'.repeat(2_001) } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...error, payload: { kind: 'error', message: 'boom', source: 'x'.repeat(501) } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...error, payload: { kind: 'error', message: 'boom', line: -1 } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...error, payload: { kind: 'error', message: 'boom', col: 1.5 } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...error, payload: { kind: 'error', message: 'boom', cookie: 'x' } }).success).toBe(false);
  expect(hostMessage.safeParse(error).success).toBe(false);
  // game.launch
  const launch = message('game.launch', { ms: 1 });
  expect(gameMessage.safeParse({ ...launch, payload: { ms: -1 } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...launch, payload: { ms: 3_600_001 } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...launch, payload: { ms: 12.5 } }).success).toBe(false);
  expect(gameMessage.safeParse({ ...launch, payload: {} }).success).toBe(false);
  expect(hostMessage.safeParse(launch).success).toBe(false);
});
