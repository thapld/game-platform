import { afterEach, expect, test, vi } from 'vitest';
import { gameMessage, message, type GameMessage, type Settings } from '@gp/protocol';
import { createSdk } from '../src/index.js';
import { describeError } from '../src/errors.js';

const trustedOrigin = 'https://portal.example';
const info = { countryCode: 'VN', locale: 'vi', device: 'desktop', applicationType: 'browser' } as const;
const opened: MessagePort[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const port of opened.splice(0)) port.close();
});

function portalSdk({ settings = { muteAudio: false } as Settings, reply }: {
  settings?: Settings;
  reply?: (request: GameMessage, port: MessagePort) => void;
} = {}) {
  const host = new EventTarget();
  const channel = new MessageChannel();
  opened.push(channel.port1, channel.port2);
  const received: GameMessage[] = [];
  const parent = {
    postMessage(data: unknown) {
      const ready = gameMessage.parse(data);
      host.dispatchEvent(Object.assign(new Event('message'), {
        origin: trustedOrigin, source: parent, data: message('sdk.handshake', {}, ready.id), ports: [channel.port1],
      }));
    },
  };
  channel.port2.onmessage = ({ data }) => {
    const request = gameMessage.parse(data);
    received.push(request);
    if (request.type === 'sdk.init') {
      channel.port2.postMessage(message('sdk.initialized', { systemInfo: info, settings, userAccountAvailable: true }, request.id));
    } else if (request.type === 'game.event' || request.type === 'game.error' || request.type === 'game.launch') {
      channel.port2.postMessage(message('game.ack', {}, request.id));
    } else {
      reply?.(request, channel.port2);
    }
  };
  const sdk = createSdk({ host, parent, portalOrigin: trustedOrigin, url: new URL('https://game.example'), locale: 'en' });
  return { sdk, host, port: channel.port2, received };
}

function errorEvent(fields: Record<string, unknown>) {
  return Object.assign(new Event('error'), fields);
}

function rejectionEvent(reason: unknown) {
  return Object.assign(new Event('unhandledrejection'), { reason });
}

test('local account link prompt follows the signed-in state and link_account_response', async () => {
  const signedOut = createSdk({ url: new URL('http://localhost/'), locale: 'en', host: new EventTarget() });
  await signedOut.init();
  expect(await signedOut.user.showAccountLinkPrompt()).toEqual({ response: 'no' });

  const signedIn = createSdk({ url: new URL('http://localhost/?user_signed_in=true'), locale: 'en', host: new EventTarget() });
  await signedIn.init();
  expect(await signedIn.user.showAccountLinkPrompt()).toEqual({ response: 'yes' });

  const declined = createSdk({
    url: new URL('http://localhost/?user_signed_in=true&link_account_response=no'), locale: 'en', host: new EventTarget(),
  });
  await declined.init();
  expect(await declined.user.showAccountLinkPrompt()).toEqual({ response: 'no' });

  const unavailable = createSdk({
    url: new URL('http://localhost/?user_signed_in=true&user_account_available=false'), locale: 'en', host: new EventTarget(),
  });
  await unavailable.init();
  expect(await unavailable.user.showAccountLinkPrompt()).toEqual({ response: 'no' });

  const disabled = createSdk({ url: new URL('https://game.example'), locale: 'en', host: new EventTarget() });
  await expect(disabled.user.showAccountLinkPrompt()).rejects.toThrow('disabled');
  expect(() => disabled.user.removeAuthListener(() => undefined)).toThrow('disabled');
});

test('portal account link prompt waits past the normal request timeout for the player answer', async () => {
  const { sdk, port, received } = portalSdk();
  await sdk.init();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const answer = sdk.user.showAccountLinkPrompt();
  await vi.waitFor(() => expect(received.some((request) => request.type === 'user.linkPrompt')).toBe(true));
  vi.advanceTimersByTime(60_000);
  const request = received.find((item) => item.type === 'user.linkPrompt')!;
  port.postMessage(message('user.linkResult', { response: 'yes' }, request.id));
  await expect(answer).resolves.toEqual({ response: 'yes' });

  const declined = sdk.user.showAccountLinkPrompt();
  await vi.waitFor(() => expect(received.filter((item) => item.type === 'user.linkPrompt')).toHaveLength(2));
  port.postMessage(message('user.linkResult', { response: 'no' }, received.at(-1)!.id));
  await expect(declined).resolves.toEqual({ response: 'no' });
});

test('removeAuthListener stops local and portal auth callbacks', async () => {
  const local = createSdk({ url: new URL('http://localhost/'), locale: 'en', host: new EventTarget() });
  await local.init();
  const removed = vi.fn();
  const kept = vi.fn();
  local.user.addAuthListener(removed);
  local.user.addAuthListener(kept);
  local.user.removeAuthListener(removed);
  expect(await local.user.showAuthPrompt()).toBe(true);
  expect(kept).toHaveBeenCalledOnce();
  expect(removed).not.toHaveBeenCalled();

  const { sdk, port } = portalSdk();
  await sdk.init();
  const listener = vi.fn();
  sdk.user.addAuthListener(listener);
  port.postMessage(message('auth.changed', { user: { id: 'u1', username: 'one' } }));
  await vi.waitFor(() => expect(listener).toHaveBeenCalledOnce());
  sdk.user.removeAuthListener(listener);
  const witness = vi.fn();
  sdk.user.addAuthListener(witness);
  port.postMessage(message('auth.changed', { user: null }));
  await vi.waitFor(() => expect(witness).toHaveBeenCalledOnce());
  expect(listener).toHaveBeenCalledOnce();
});

test('settings.disableChat defaults to false and propagates portal changes', async () => {
  const { sdk, port } = portalSdk();
  await sdk.init();
  expect(sdk.game.settings).toEqual({ muteAudio: false, disableChat: false });
  const changed = vi.fn();
  sdk.game.addSettingsChangeListener(changed);
  port.postMessage(message('settings.changed', { muteAudio: false, disableChat: true }));
  await vi.waitFor(() => expect(changed).toHaveBeenCalledExactlyOnceWith({ muteAudio: false, disableChat: true }));
  expect(sdk.game.settings).toEqual({ muteAudio: false, disableChat: true });

  const chatDisabled = portalSdk({ settings: { muteAudio: true, disableChat: true } });
  await chatDisabled.sdk.init();
  expect(chatDisabled.sdk.game.settings).toEqual({ muteAudio: true, disableChat: true });

  const local = createSdk({ url: new URL('http://localhost/?disable_chat=true'), locale: 'en', host: new EventTarget() });
  await local.init();
  expect(local.game.settings).toEqual({ muteAudio: false, disableChat: true });
});

test('describeError truncates messages, sources, and stacks and ignores invalid positions', () => {
  const error = new Error('x'.repeat(800));
  error.stack = 's'.repeat(5_000);
  expect(describeError(errorEvent({
    message: 'm'.repeat(900), filename: `https://g.example/${'f'.repeat(900)}`, lineno: 3, colno: 7, error,
  }))).toEqual({
    kind: 'error', message: 'm'.repeat(500), source: `https://g.example/${'f'.repeat(900)}`.slice(0, 500), line: 3, col: 7, stack: 's'.repeat(2_000),
  });
  expect(describeError(errorEvent({ message: '', lineno: -1, colno: 1.5, error }))).toEqual({
    kind: 'error', message: 'x'.repeat(500), stack: 's'.repeat(2_000),
  });
  expect(describeError(rejectionEvent('plain reason'))).toEqual({ kind: 'unhandledrejection', message: 'plain reason' });
  expect(describeError(rejectionEvent(Object.create(null)))).toEqual({ kind: 'unhandledrejection', message: 'Unknown error' });
});

test('portal SDK forwards uncaught errors after init and rate limits them to 10 per minute', async () => {
  let now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const { sdk, host, received } = portalSdk();
  host.dispatchEvent(errorEvent({ message: 'before init' }));
  await sdk.init();

  const failure = new Error('boom');
  host.dispatchEvent(errorEvent({ message: 'Uncaught Error: boom', filename: 'https://game.example/main.js', lineno: 10, colno: 2, error: failure }));
  host.dispatchEvent(rejectionEvent(new Error('rejected')));
  for (let index = 0; index < 10; index++) host.dispatchEvent(errorEvent({ message: `flood ${index}` }));

  await vi.waitFor(() => expect(received.filter((item) => item.type === 'game.error')).toHaveLength(10));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const errors = received.filter((item) => item.type === 'game.error').map((item) => item.payload);
  expect(errors).toHaveLength(10);
  expect(errors.some((error) => error.message === 'before init')).toBe(false);
  expect(errors[0]).toMatchObject({
    kind: 'error', message: 'Uncaught Error: boom', source: 'https://game.example/main.js', line: 10, col: 2, stack: expect.stringContaining('boom'),
  });
  expect(errors[1]).toMatchObject({ kind: 'unhandledrejection', message: 'rejected' });
  expect(errors.at(-1)?.message).toBe('flood 7');

  now += 60_000;
  host.dispatchEvent(errorEvent({ message: 'after window' }));
  await vi.waitFor(() => expect(received.filter((item) => item.type === 'game.error')).toHaveLength(11));
  expect(received.at(-1)?.payload).toEqual({ kind: 'error', message: 'after window' });
});

test('local SDK reports captured errors to the debug log and disabled SDK installs no listeners', async () => {
  const report = vi.fn();
  const host = new EventTarget();
  const sdk = createSdk({ url: new URL('http://localhost/'), locale: 'en', host, report });
  await sdk.init();
  host.dispatchEvent(rejectionEvent(new Error('lost')));
  expect(report).toHaveBeenCalledWith('error (unhandledrejection): lost');

  const disabledHost = new EventTarget();
  const add = vi.spyOn(disabledHost, 'addEventListener');
  const disabled = createSdk({ url: new URL('https://game.example'), locale: 'en', host: disabledHost });
  await expect(disabled.init()).rejects.toThrow('disabled');
  expect(add.mock.calls.map(([type]) => type)).not.toContain('error');
});

test('emits one launch event measuring the first loadingStart to loadingStop', async () => {
  let now = 500;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const { sdk, received } = portalSdk();
  await sdk.init();

  await sdk.game.loadingStop();
  expect(received.some((item) => item.type === 'game.launch')).toBe(false);

  await sdk.game.loadingStart();
  now += 1_234.4;
  await sdk.game.loadingStart();
  now += 100;
  await sdk.game.loadingStop();
  await vi.waitFor(() => expect(received.filter((item) => item.type === 'game.launch')).toHaveLength(1));
  const types = received.map((item) => item.type === 'game.event' ? item.payload.event : item.type);
  expect(types.slice(-2)).toEqual(['loadingStop', 'game.launch']);
  expect(received.find((item) => item.type === 'game.launch')?.payload).toEqual({ ms: 1_334 });

  await sdk.game.loadingStart();
  now += 50;
  await sdk.game.loadingStop();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(received.filter((item) => item.type === 'game.launch')).toHaveLength(1);
});

test('local launch is logged and launches longer than the protocol cap are dropped', async () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const report = vi.fn();
  const sdk = createSdk({ url: new URL('http://localhost/'), locale: 'en', host: new EventTarget(), report });
  await sdk.init();
  await sdk.game.loadingStart();
  now = 2_000;
  await sdk.game.loadingStop();
  expect(report).toHaveBeenCalledWith('launch (2000 ms)');

  const slow = portalSdk();
  await slow.sdk.init();
  now = 0;
  await slow.sdk.game.loadingStart();
  now = 3_600_001;
  await slow.sdk.game.loadingStop();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(slow.received.some((item) => item.type === 'game.launch')).toBe(false);
});
