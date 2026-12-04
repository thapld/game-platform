import { afterEach, expect, test, vi } from 'vitest';
import { hostMessage, message, type GameMessage, type GameUser, type HostMessage } from '@gp/protocol';
import { createAdController, createHostBridge, respondToAuth, type BridgeAuth } from '../src/index.js';

const origin = 'https://sample.games.example';
const player: GameUser = { id: 'u1', username: 'player_1' };
const cleanups: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function auth(overrides: Partial<BridgeAuth> = {}): BridgeAuth {
  return {
    getUser: async () => player,
    getUserToken: async () => null,
    showAuthPrompt: () => true,
    subscribe: () => () => undefined,
    ...overrides,
  };
}

async function connectBridge(options: Partial<Parameters<typeof createHostBridge>[0]> = {}) {
  const host = new EventTarget();
  let port!: MessagePort;
  const frame = {
    postMessage(_data: unknown, _origin: string, transfer?: Transferable[]) { port = transfer?.[0] as MessagePort; },
  };
  const bridge = createHostBridge({
    host,
    frame: () => frame,
    gameOrigin: origin,
    ads: createAdController({ provider: { show: async () => undefined } }),
    systemInfo: { countryCode: 'ZZ', locale: 'en', device: 'desktop', applicationType: 'browser' },
    ...options,
  });
  host.dispatchEvent(Object.assign(new Event('message'), { origin, source: frame, data: message('sdk.ready', {}), ports: [] }));
  const replies: HostMessage[] = [];
  port.onmessage = ({ data }) => replies.push(hostMessage.parse(data));
  cleanups.push(() => {
    bridge.close();
    port.close();
  });
  async function send(request: GameMessage, count = replies.length + 1) {
    port.postMessage(request);
    await vi.waitFor(() => expect(replies.length).toBeGreaterThanOrEqual(count));
    return replies.find((reply) => reply.id === request.id);
  }
  const initialized = await send(message('sdk.init', {}));
  return { bridge, replies, send, initialized };
}

test('account link prompt asks signed-in players and returns their answer', async () => {
  const showAccountLinkPrompt = vi.fn<() => Promise<'yes' | 'no'>>().mockResolvedValueOnce('yes').mockResolvedValueOnce('no');
  const { send } = await connectBridge({ auth: auth({ showAccountLinkPrompt }) });
  expect(await send(message('user.linkPrompt', {}))).toMatchObject({ type: 'user.linkResult', payload: { response: 'yes' } });
  expect(await send(message('user.linkPrompt', {}))).toMatchObject({ type: 'user.linkResult', payload: { response: 'no' } });
  expect(showAccountLinkPrompt).toHaveBeenCalledTimes(2);
});

test('account link prompt answers no without a modal when the player is signed out or the portal fails', async () => {
  const showAccountLinkPrompt = vi.fn(async () => 'yes' as const);
  const signedOut = await respondToAuth(message('user.linkPrompt', {}), auth({ getUser: async () => null, showAccountLinkPrompt }));
  expect(signedOut).toMatchObject({ type: 'user.linkResult', payload: { response: 'no' } });
  const sessionError = await respondToAuth(message('user.linkPrompt', {}), auth({
    getUser: async () => { throw new Error('offline'); }, showAccountLinkPrompt,
  }));
  expect(sessionError).toMatchObject({ payload: { response: 'no' } });
  expect(showAccountLinkPrompt).not.toHaveBeenCalled();

  const failingModal = await respondToAuth(message('user.linkPrompt', {}), auth({
    showAccountLinkPrompt: async () => { throw new Error('closed'); },
  }));
  expect(failingModal).toMatchObject({ payload: { response: 'no' } });
  expect(await respondToAuth(message('user.linkPrompt', {}), auth())).toMatchObject({ payload: { response: 'no' } });
  expect(await respondToAuth(message('user.linkPrompt', {}), undefined)).toMatchObject({ payload: { response: 'no' } });
});

test('account link requests are ignored before sdk.init', async () => {
  const host = new EventTarget();
  let port!: MessagePort;
  const frame = { postMessage(_data: unknown, _origin: string, transfer?: Transferable[]) { port = transfer?.[0] as MessagePort; } };
  const showAccountLinkPrompt = vi.fn(async () => 'yes' as const);
  const bridge = createHostBridge({
    host, frame: () => frame, gameOrigin: origin,
    ads: createAdController({ provider: { show: async () => undefined } }),
    systemInfo: { countryCode: 'ZZ', locale: 'en', device: 'desktop', applicationType: 'browser' },
    auth: auth({ showAccountLinkPrompt }),
  });
  host.dispatchEvent(Object.assign(new Event('message'), { origin, source: frame, data: message('sdk.ready', {}), ports: [] }));
  cleanups.push(() => { bridge.close(); port.close(); });
  port.postMessage(message('user.linkPrompt', {}));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(showAccountLinkPrompt).not.toHaveBeenCalled();
});

test('disableChat defaults to false and setSettings propagates it to the game', async () => {
  const { bridge, replies, initialized } = await connectBridge();
  expect(initialized).toMatchObject({ type: 'sdk.initialized', payload: { settings: { muteAudio: false, disableChat: false } } });
  bridge.setSettings({ muteAudio: true, disableChat: true });
  await vi.waitFor(() => expect(replies.at(-1)).toMatchObject({
    type: 'settings.changed', payload: { muteAudio: true, disableChat: true },
  }));
  bridge.setSettings({ muteAudio: true });
  await vi.waitFor(() => expect(replies.at(-1)).toMatchObject({
    type: 'settings.changed', payload: { muteAudio: true, disableChat: false },
  }));

  const preset = await connectBridge({ initialSettings: { muteAudio: false, disableChat: true } });
  expect(preset.initialized).toMatchObject({ payload: { settings: { muteAudio: false, disableChat: true } } });
});

test('forwards game errors with a portal-side cap of 10 per minute and acknowledges every report', async () => {
  let now = 5_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const onGameError = vi.fn();
  const { send } = await connectBridge({ onGameError });
  for (let index = 0; index < 12; index++) {
    expect(await send(message('game.error', { kind: 'error', message: `e${index}` }))).toMatchObject({ type: 'game.ack' });
  }
  expect(onGameError).toHaveBeenCalledTimes(10);
  expect(onGameError).toHaveBeenNthCalledWith(1, { kind: 'error', message: 'e0' });
  now += 60_000;
  await send(message('game.error', { kind: 'unhandledrejection', message: 'later', stack: 'at x' }));
  expect(onGameError).toHaveBeenCalledTimes(11);
  expect(onGameError).toHaveBeenLastCalledWith({ kind: 'unhandledrejection', message: 'later', stack: 'at x' });
});

test('forwards only the first launch measurement', async () => {
  const onLaunch = vi.fn();
  const { send } = await connectBridge({ onLaunch });
  expect(await send(message('game.launch', { ms: 1_500 }))).toMatchObject({ type: 'game.ack' });
  expect(await send(message('game.launch', { ms: 10 }))).toMatchObject({ type: 'game.ack' });
  expect(onLaunch).toHaveBeenCalledExactlyOnceWith(1_500);
});
