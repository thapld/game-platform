import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, test, vi } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const jslibPath = resolve(here, '../Assets/Plugins/WebGL/GPSDK.jslib');
const jslibSource = readFileSync(jslibPath, 'utf8');

type SendCall = { gameObject: string; method: string; payload: unknown; raw: string };

interface MockSdk {
  init?: () => Promise<void> | void;
  environment?: string;
  systemInfo?: Record<string, unknown>;
  game?: {
    loadingStart?: () => Promise<void> | void;
    loadingStop?: () => Promise<void> | void;
    gameplayStart?: () => Promise<void> | void;
    gameplayStop?: () => Promise<void> | void;
    happytime?: () => Promise<void> | void;
    settings?: { muteAudio: boolean };
    addSettingsChangeListener?: (cb: (val: { muteAudio: boolean }) => void) => () => void;
  };
  ad?: {
    requestAd?: (
      placement: string,
      callbacks?: {
        adStarted?: () => void;
        adFinished?: () => void;
        adError?: (code: string) => void;
      },
    ) => Promise<void> | void;
    hasAdblock?: () => Promise<boolean> | boolean;
  };
  banner?: {
    requestBanner?: (opts: { id: string; width: number; height: number; x: number; y: number }) => Promise<void> | void;
    clearBanner?: (id: string) => Promise<void> | void;
    clearAllBanners?: () => Promise<void> | void;
  };
  user?: {
    isUserAccountAvailable?: boolean;
    getUser?: () => Promise<{ id: string; username: string } | null> | { id: string; username: string } | null;
    showAuthPrompt?: () => Promise<boolean> | boolean;
    getUserToken?: () => Promise<string | null> | string | null;
    addAuthListener?: (cb: (user: { id: string; username: string } | null) => void) => () => void;
  };
  achievements?: {
    unlock?: (id: string) => Promise<unknown> | unknown;
    progress?: (id: string, value: number) => Promise<unknown> | unknown;
    list?: () => Promise<unknown> | unknown;
  };
  data?: {
    getItem?: (key: string) => Promise<string | null> | string | null;
    setItem?: (key: string, value: string) => Promise<void> | void;
    removeItem?: (key: string) => Promise<void> | void;
    clear?: () => Promise<void> | void;
  };
  leaderboard?: {
    submitScore?: (boardId: string, score: number) => Promise<unknown> | unknown;
    getTop?: (boardId: string, opts?: { limit?: number }) => Promise<unknown> | unknown;
    getAround?: (boardId: string) => Promise<unknown> | unknown;
  };
}

function createHarness(options: { sdk?: MockSdk | null; useModuleSendMessage?: boolean } = {}) {
  const heap = new Uint8Array(65536);
  let heapPtr = 8; // Reserve 0 as NULL pointer.
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const _malloc = vi.fn((size: number) => {
    const ptr = heapPtr;
    heapPtr += size;
    return ptr;
  });

  const lengthBytesUTF8 = vi.fn((str: string) => encoder.encode(str).length);

  const stringToUTF8 = vi.fn((str: string, outPtr: number, maxBytes: number) => {
    if (maxBytes <= 0) return;
    const encoded = encoder.encode(str);
    const limit = Math.min(encoded.length, maxBytes - 1);
    heap.set(encoded.subarray(0, limit), outPtr);
    heap[outPtr + limit] = 0;
  });

  const UTF8ToString = vi.fn((ptr: number) => {
    if (!ptr) throw new Error('UTF8ToString should not be called with null pointer');
    let end = ptr;
    while (end < heap.length && heap[end] !== 0) end++;
    return decoder.decode(heap.subarray(ptr, end));
  });

  function allocInput(str: string): number {
    const len = lengthBytesUTF8(str) + 1;
    const ptr = _malloc(len);
    stringToUTF8(str, ptr, len);
    return ptr;
  }

  function readOutput(ptr: number): string | null {
    if (ptr === 0) return null;
    return UTF8ToString(ptr);
  }

  const messages: SendCall[] = [];
  const recordSend = (gameObject: string, method: string, raw: string) => {
    let payload: unknown = raw;
    try {
      payload = JSON.parse(raw);
    } catch {
      // Keep raw string when not JSON.
    }
    messages.push({ gameObject, method, payload, raw });
  };

  const globalSendMessage = options.useModuleSendMessage ? undefined : vi.fn(recordSend);
  const moduleObj: Record<string, unknown> = {
    ...(options.useModuleSendMessage ? { SendMessage: vi.fn(recordSend) } : {}),
  };

  const library: Record<string, unknown> = {};
  const LibraryManager = { library };
  const mergeInto = (target: Record<string, unknown>, source: Record<string, unknown>) => {
    Object.assign(target, source);
  };

  const context: Record<string, unknown> = {
    LibraryManager,
    mergeInto,
    Module: moduleObj,
    UTF8ToString,
    stringToUTF8,
    lengthBytesUTF8,
    _malloc,
    Promise,
    JSON,
    String,
    Number,
    Boolean,
    Array,
    Object,
    window: options.sdk === null ? {} : { GPSDK: options.sdk },
    globalThis: {},
  };
  if (globalSendMessage) {
    context.SendMessage = globalSendMessage;
  }
  context.globalThis = context;

  vm.createContext(context);
  vm.runInContext(jslibSource, context);

  // Bind Emscripten `$` library helpers (such as `$GPSDK` -> `GPSDK`) into runtime scope.
  for (const [key, value] of Object.entries(library)) {
    if (key.startsWith('$') && !key.includes('__')) {
      context[key.slice(1)] = value;
    }
  }

  const fns = library as Record<string, (...args: unknown[]) => unknown>;

  async function flushPromises() {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  return {
    fns,
    library,
    moduleObj,
    globalSendMessage,
    messages,
    allocInput,
    readOutput,
    flushPromises,
    UTF8ToString,
    stringToUTF8,
    lengthBytesUTF8,
    _malloc,
    setWindowSdk(sdk: MockSdk | undefined) {
      (context.window as { GPSDK?: MockSdk }).GPSDK = sdk;
    },
  };
}

describe('GPSDK.jslib', () => {
  test('declares $GPSDK dependency on every exported function', () => {
    const { library } = createHarness();
    for (const [key, value] of Object.entries(library)) {
      if (!key.startsWith('$') && !key.endsWith('__deps') && typeof value === 'function') {
        expect(library[`${key}__deps`]).toContain('$GPSDK');
      }
    }
  });

  test('core module initializes, reads environment and systemInfo, and handles missing SDK', async () => {
    const sdk: MockSdk = {
      environment: 'disabled',
      init: vi.fn(async () => {
        sdk.environment = 'portal';
      }),
      get systemInfo() {
        if (sdk.environment === 'disabled') throw new Error('disabled');
        return { countryCode: 'VN', locale: 'vi-VN', device: 'desktop', applicationType: 'browser' };
      },
      game: {
        get settings() {
          return { muteAudio: true };
        },
      },
      user: {
        isUserAccountAvailable: true,
      },
    };

    const h = createHarness({ sdk });
    expect(h.fns.GPSDK_IsAvailable()).toBe(0);
    expect(h.readOutput(h.fns.GPSDK_GetEnvironment() as number)).toBe('disabled');
    expect(h.readOutput(h.fns.GPSDK_GetSystemInfo() as number)).toBeNull();

    h.fns.GPSDK_Init(h.allocInput('__GPSDKBridge'), h.allocInput('req_1'));
    await h.flushPromises();

    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(h.messages[0]).toMatchObject({
      gameObject: '__GPSDKBridge',
      method: 'OnInitResponse',
      payload: {
        requestId: 'req_1',
        ok: true,
        environment: 'portal',
        systemInfo: { countryCode: 'VN', locale: 'vi-VN', device: 'desktop', applicationType: 'browser' },
        settings: { muteAudio: true },
        userAccountAvailable: true,
      },
    });
    expect(h.fns.GPSDK_IsAvailable()).toBe(1);
    expect(h.readOutput(h.fns.GPSDK_GetEnvironment() as number)).toBe('portal');
    expect(JSON.parse(h.readOutput(h.fns.GPSDK_GetSystemInfo() as number)!)).toEqual({
      countryCode: 'VN',
      locale: 'vi-VN',
      device: 'desktop',
      applicationType: 'browser',
    });

    // Missing SDK guard
    h.setWindowSdk(undefined);
    expect(h.fns.GPSDK_IsAvailable()).toBe(0);
    expect(h.readOutput(h.fns.GPSDK_GetEnvironment() as number)).toBe('disabled');
    expect(h.readOutput(h.fns.GPSDK_GetSystemInfo() as number)).toBeNull();

    h.fns.GPSDK_Init(h.allocInput('__GPSDKBridge'), h.allocInput('req_2'));
    expect(h.messages[1]).toMatchObject({
      method: 'OnInitResponse',
      payload: {
        requestId: 'req_2',
        ok: false,
        environment: 'disabled',
      },
    });
  });

  test('core init propagates async rejection error', async () => {
    const sdk: MockSdk = {
      environment: 'disabled',
      init: vi.fn(async () => {
        throw new Error('handshake timeout');
      }),
    };
    const h = createHarness({ sdk });
    h.fns.GPSDK_Init(h.allocInput('__GPSDKBridge'), h.allocInput('req_err'));
    await h.flushPromises();

    expect(h.messages[0]).toMatchObject({
      method: 'OnInitResponse',
      payload: {
        requestId: 'req_err',
        ok: false,
        error: 'handshake timeout',
      },
    });
  });

  test('game lifecycle, settings, and settings listener work and unsubscribe cleanly', async () => {
    let listener: ((val: { muteAudio: boolean }) => void) | undefined;
    const unsubscribe = vi.fn();
    const sdk: MockSdk = {
      environment: 'local',
      game: {
        loadingStart: vi.fn(async () => undefined),
        loadingStop: vi.fn(async () => undefined),
        gameplayStart: vi.fn(async () => undefined),
        gameplayStop: vi.fn(async () => undefined),
        happytime: vi.fn(async () => undefined),
        settings: { muteAudio: false },
        addSettingsChangeListener: vi.fn((cb) => {
          listener = cb;
          return unsubscribe;
        }),
      },
    };
    const h = createHarness({ sdk });
    const go = h.allocInput('__GPSDKBridge');

    h.fns.GPSDK_Game_LoadingStart(go, h.allocInput('r1'));
    h.fns.GPSDK_Game_LoadingStop(go, h.allocInput('r2'));
    h.fns.GPSDK_Game_GameplayStart(go, h.allocInput('r3'));
    h.fns.GPSDK_Game_GameplayStop(go, h.allocInput('r4'));
    h.fns.GPSDK_Game_Happytime(go, h.allocInput('r5'));
    await h.flushPromises();

    expect(sdk.game?.loadingStart).toHaveBeenCalledTimes(1);
    expect(sdk.game?.loadingStop).toHaveBeenCalledTimes(1);
    expect(sdk.game?.gameplayStart).toHaveBeenCalledTimes(1);
    expect(sdk.game?.gameplayStop).toHaveBeenCalledTimes(1);
    expect(sdk.game?.happytime).toHaveBeenCalledTimes(1);
    expect(h.messages.filter((m) => m.method === 'OnVoidResponse')).toHaveLength(5);

    expect(JSON.parse(h.readOutput(h.fns.GPSDK_Game_GetSettings() as number)!)).toEqual({ muteAudio: false });

    expect(h.fns.GPSDK_Game_AddSettingsChangeListener(go)).toBe(1);
    listener?.({ muteAudio: true });
    expect(h.messages.at(-1)).toMatchObject({
      method: 'OnSettingsChanged',
      payload: { muteAudio: true },
    });

    h.fns.GPSDK_Game_RemoveSettingsChangeListener();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test('ad module forwards midgame/rewarded callbacks, Module hooks, adError, and hasAdblock', async () => {
    const sdk: MockSdk = {
      environment: 'portal',
      ad: {
        requestAd: vi.fn(async (placement, callbacks) => {
          if (placement === 'midgame') {
            callbacks?.adStarted?.();
            callbacks?.adFinished?.();
            return;
          }
          callbacks?.adError?.('adCooldown');
        }),
        hasAdblock: vi.fn(async () => true),
      },
    };
    const h = createHarness({ sdk, useModuleSendMessage: true });
    const onStartedHook = vi.fn();
    const onFinishedHook = vi.fn();
    const onErrorHook = vi.fn();
    h.moduleObj.onGPSDKAdStarted = onStartedHook;
    h.moduleObj.onGPSDKAdFinished = onFinishedHook;
    h.moduleObj.onGPSDKAdError = onErrorHook;

    const go = h.allocInput('__GPSDKBridge');
    h.fns.GPSDK_Ad_RequestAd(h.allocInput('midgame'), go, h.allocInput('ad_1'));
    await h.flushPromises();

    expect(onStartedHook).toHaveBeenCalledWith('midgame');
    expect(onFinishedHook).toHaveBeenCalledWith('midgame');
    expect(h.messages[0]).toMatchObject({
      method: 'OnAdEvent',
      payload: { requestId: 'ad_1', event: 'started' },
    });
    expect(h.messages[1]).toMatchObject({
      method: 'OnAdEvent',
      payload: { requestId: 'ad_1', event: 'finished' },
    });

    h.fns.GPSDK_Ad_RequestAd(h.allocInput('rewarded'), go, h.allocInput('ad_2'));
    await h.flushPromises();
    expect(onErrorHook).toHaveBeenCalledWith('adCooldown', 'rewarded');
    expect(h.messages.filter((m) => (m.payload as { requestId?: string }).requestId === 'ad_2')).toEqual([
      expect.objectContaining({
        method: 'OnAdEvent',
        payload: { requestId: 'ad_2', event: 'error', error: 'adCooldown' },
      }),
    ]);

    // Invalid placement and missing SDK guards
    h.fns.GPSDK_Ad_RequestAd(h.allocInput('invalid'), go, h.allocInput('ad_3'));
    expect(h.messages.at(-1)).toMatchObject({
      method: 'OnAdEvent',
      payload: { requestId: 'ad_3', event: 'error', error: 'other' },
    });

    h.fns.GPSDK_Ad_HasAdblock(go, h.allocInput('ab_1'));
    await h.flushPromises();
    expect(h.messages.at(-1)).toMatchObject({
      method: 'OnBoolResponse',
      payload: { requestId: 'ab_1', ok: true, value: true },
    });

    h.setWindowSdk(undefined);
    h.fns.GPSDK_Ad_RequestAd(h.allocInput('midgame'), go, h.allocInput('ad_4'));
    h.fns.GPSDK_Ad_HasAdblock(go, h.allocInput('ab_2'));
    expect(h.messages.at(-2)).toMatchObject({
      method: 'OnAdEvent',
      payload: { requestId: 'ad_4', event: 'error', error: 'other' },
    });
    expect(h.messages.at(-1)).toMatchObject({
      method: 'OnBoolResponse',
      payload: { requestId: 'ab_2', ok: false, value: false },
    });
  });

  test('banner module validates standard sizes and forwards request/clear/clearAll', async () => {
    const sdk: MockSdk = {
      environment: 'portal',
      banner: {
        requestBanner: vi.fn(async () => undefined),
        clearBanner: vi.fn(async () => undefined),
        clearAllBanners: vi.fn(async () => undefined),
      },
    };
    const h = createHarness({ sdk });
    const go = h.allocInput('__GPSDKBridge');
    const sizes: Array<[number, number]> = [
      [300, 250],
      [728, 90],
      [320, 50],
      [300, 600],
    ];
    sizes.forEach(([w, height], idx) => {
      h.fns.GPSDK_Banner_RequestBanner(h.allocInput(`slot-${idx}`), w, height, idx * 10, 20, go, h.allocInput(`b_${idx}`));
    });
    h.fns.GPSDK_Banner_RequestBanner(h.allocInput('bad-ad'), 400, 400, 0, 0, go, h.allocInput('b_bad'));
    h.fns.GPSDK_Banner_RequestBanner(0, 300, 250, 0, 0, go, h.allocInput('b_empty'));
    h.fns.GPSDK_Banner_ClearBanner(h.allocInput('slot-0'), go, h.allocInput('b_clear'));
    h.fns.GPSDK_Banner_ClearAllBanners(go, h.allocInput('b_clear_all'));
    await h.flushPromises();

    expect(sdk.banner?.requestBanner).toHaveBeenCalledTimes(4);
    expect(sdk.banner?.requestBanner).toHaveBeenNthCalledWith(1, {
      id: 'slot-0',
      width: 300,
      height: 250,
      x: 0,
      y: 20,
    });
    expect(sdk.banner?.clearBanner).toHaveBeenCalledExactlyOnceWith('slot-0');
    expect(sdk.banner?.clearAllBanners).toHaveBeenCalledTimes(1);

    for (let idx = 0; idx < sizes.length; idx++) {
      expect(h.messages.find((m) => (m.payload as { requestId?: string }).requestId === `b_${idx}`)).toMatchObject({
        payload: { ok: true },
      });
    }
    expect(h.messages.find((m) => (m.payload as { requestId?: string }).requestId === 'b_bad')).toMatchObject({
      payload: { ok: false, error: 'Unsupported banner size: 400x400' },
    });
    expect(h.messages.find((m) => (m.payload as { requestId?: string }).requestId === 'b_empty')).toMatchObject({
      payload: { ok: false, error: 'Banner id is required' },
    });
  });

  test('missing sub-modules and async rejections report errors safely across all modules', async () => {
    const h = createHarness({ sdk: { environment: 'local' } });
    const go = h.allocInput('__GPSDKBridge');

    expect(h.fns.GPSDK_Game_GetSettings()).toBe(0);
    expect(h.fns.GPSDK_Game_AddSettingsChangeListener(go)).toBe(0);
    expect(h.fns.GPSDK_User_IsAvailable()).toBe(0);
    expect(h.fns.GPSDK_User_AddAuthListener(go)).toBe(0);

    h.fns.GPSDK_Game_LoadingStart(go, h.allocInput('m_ls'));
    h.fns.GPSDK_Banner_RequestBanner(h.allocInput('s1'), 300, 250, 0, 0, go, h.allocInput('m_br'));
    h.fns.GPSDK_Banner_ClearBanner(h.allocInput('s1'), go, h.allocInput('m_bc'));
    h.fns.GPSDK_Banner_ClearAllBanners(go, h.allocInput('m_bca'));
    h.fns.GPSDK_User_GetUser(go, h.allocInput('m_ug'));
    h.fns.GPSDK_User_ShowAuthPrompt(go, h.allocInput('m_up'));
    h.fns.GPSDK_User_GetUserToken(go, h.allocInput('m_ut'));
    h.fns.GPSDK_Achievements_Unlock(h.allocInput('a1'), go, h.allocInput('m_au'));
    h.fns.GPSDK_Achievements_Progress(h.allocInput('a1'), 1, go, h.allocInput('m_ap'));
    h.fns.GPSDK_Achievements_List(go, h.allocInput('m_al'));
    h.fns.GPSDK_Data_GetItem(h.allocInput('k1'), go, h.allocInput('m_dg'));
    h.fns.GPSDK_Data_SetItem(h.allocInput('k1'), h.allocInput('v1'), go, h.allocInput('m_ds'));
    h.fns.GPSDK_Data_RemoveItem(h.allocInput('k1'), go, h.allocInput('m_dr'));
    h.fns.GPSDK_Data_Clear(go, h.allocInput('m_dc'));
    h.fns.GPSDK_Leaderboard_SubmitScore(h.allocInput('lb'), 10, go, h.allocInput('m_lbs'));
    h.fns.GPSDK_Leaderboard_GetTop(h.allocInput('lb'), 0, go, h.allocInput('m_lbt'));
    h.fns.GPSDK_Leaderboard_GetAround(h.allocInput('lb'), go, h.allocInput('m_lba'));

    for (const id of [
      'm_ls', 'm_br', 'm_bc', 'm_bca', 'm_ug', 'm_up', 'm_ut',
      'm_au', 'm_ap', 'm_al', 'm_dg', 'm_ds', 'm_dr', 'm_dc',
      'm_lbs', 'm_lbt', 'm_lba',
    ]) {
      const msg = h.messages.find((m) => (m.payload as { requestId?: string }).requestId === id);
      expect(msg).toBeDefined();
      expect((msg?.payload as { ok: boolean }).ok).toBe(false);
    }

    // Also verify getTop omits options when limit <= 0.
    const getTop = vi.fn(async () => []);
    h.setWindowSdk({ environment: 'portal', leaderboard: { getTop } });
    h.fns.GPSDK_Leaderboard_GetTop(h.allocInput('lb'), 0, go, h.allocInput('lb_nolimit'));
    await h.flushPromises();
    expect(getTop).toHaveBeenCalledExactlyOnceWith('lb');
  });

  test('user module handles availability, user lookup, auth prompt, token, and auth listener', async () => {
    let authCb: ((user: { id: string; username: string } | null) => void) | undefined;
    const unsubscribe = vi.fn();
    const sdk: MockSdk = {
      environment: 'portal',
      user: {
        isUserAccountAvailable: true,
        getUser: vi.fn(async () => ({ id: 'u1', username: 'Nova' })),
        showAuthPrompt: vi.fn(async () => true),
        getUserToken: vi.fn(async () => 'jwt.token.here'),
        addAuthListener: vi.fn((cb) => {
          authCb = cb;
          return unsubscribe;
        }),
      },
    };
    const h = createHarness({ sdk });
    const go = h.allocInput('__GPSDKBridge');

    expect(h.fns.GPSDK_User_IsAvailable()).toBe(1);
    h.fns.GPSDK_User_GetUser(go, h.allocInput('u_get'));
    h.fns.GPSDK_User_ShowAuthPrompt(go, h.allocInput('u_prompt'));
    h.fns.GPSDK_User_GetUserToken(go, h.allocInput('u_tok'));
    expect(h.fns.GPSDK_User_AddAuthListener(go)).toBe(1);
    await h.flushPromises();

    expect(h.messages[0]).toMatchObject({
      method: 'OnUserResponse',
      payload: { requestId: 'u_get', ok: true, hasUser: true, user: { id: 'u1', username: 'Nova' } },
    });
    expect(h.messages[1]).toMatchObject({
      method: 'OnBoolResponse',
      payload: { requestId: 'u_prompt', ok: true, value: true },
    });
    expect(h.messages[2]).toMatchObject({
      method: 'OnStringResponse',
      payload: { requestId: 'u_tok', ok: true, hasValue: true, value: 'jwt.token.here' },
    });

    authCb?.({ id: 'u2', username: 'Pilot' });
    authCb?.(null);
    expect(h.messages[3]).toMatchObject({
      method: 'OnAuthChanged',
      payload: { hasUser: true, user: { id: 'u2', username: 'Pilot' } },
    });
    expect(h.messages[4]).toMatchObject({
      method: 'OnAuthChanged',
      payload: { hasUser: false, user: { id: '', username: '' } },
    });

    h.fns.GPSDK_User_RemoveAuthListener();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test('achievements, data, and leaderboard modules handle UTF-8, null values, and missing modules', async () => {
    const sdk: MockSdk = {
      environment: 'portal',
      achievements: {
        unlock: vi.fn(async (id) => ({ id, title: 'First Win', xp: 100, unlocked: true })),
        progress: vi.fn(async (id, value) => ({ id, progress: value, target: 10, unlocked: false })),
        list: vi.fn(async () => [{ id: 'a1', title: 'First Win', xp: 100, unlocked: true }]),
      },
      data: {
        getItem: vi.fn(async (key) => (key === 'save' ? 'level=5;name=Việt' : null)),
        setItem: vi.fn(async () => undefined),
        removeItem: vi.fn(async () => undefined),
        clear: vi.fn(async () => undefined),
      },
      leaderboard: {
        submitScore: vi.fn(async (_boardId, score) => ({ rank: 3, score })),
        getTop: vi.fn(async () => [{ rank: 1, userId: 'u1', username: 'Ace', score: 999 }]),
        getAround: vi.fn(async () => ({ entries: [{ rank: 3, userId: 'u3', username: 'Me', score: 500 }] })),
      },
    };
    const h = createHarness({ sdk });
    const go = h.allocInput('__GPSDKBridge');

    h.fns.GPSDK_Achievements_Unlock(h.allocInput('a1'), go, h.allocInput('ach_1'));
    h.fns.GPSDK_Achievements_Progress(h.allocInput('a2'), 4, go, h.allocInput('ach_2'));
    h.fns.GPSDK_Achievements_List(go, h.allocInput('ach_3'));

    h.fns.GPSDK_Data_SetItem(h.allocInput('save'), h.allocInput('level=5;name=Việt'), go, h.allocInput('d_set'));
    h.fns.GPSDK_Data_GetItem(h.allocInput('save'), go, h.allocInput('d_get1'));
    h.fns.GPSDK_Data_GetItem(h.allocInput('missing'), go, h.allocInput('d_get2'));
    h.fns.GPSDK_Data_RemoveItem(h.allocInput('save'), go, h.allocInput('d_rm'));
    h.fns.GPSDK_Data_Clear(go, h.allocInput('d_clr'));

    h.fns.GPSDK_Leaderboard_SubmitScore(h.allocInput('highscores'), 500, go, h.allocInput('lb_1'));
    h.fns.GPSDK_Leaderboard_GetTop(h.allocInput('highscores'), 5, go, h.allocInput('lb_2'));
    h.fns.GPSDK_Leaderboard_GetAround(h.allocInput('highscores'), go, h.allocInput('lb_3'));

    await h.flushPromises();

    const byReq = (id: string) => h.messages.find((m) => (m.payload as { requestId?: string }).requestId === id);

    expect(byReq('ach_1')).toMatchObject({
      method: 'OnAchievementResponse',
      payload: { ok: true, achievement: { id: 'a1', title: 'First Win', xp: 100, unlocked: true } },
    });
    expect(byReq('ach_2')).toMatchObject({
      method: 'OnAchievementResponse',
      payload: { ok: true, achievement: { id: 'a2', progress: 4, target: 10, unlocked: false } },
    });
    expect(byReq('ach_3')).toMatchObject({
      method: 'OnAchievementListResponse',
      payload: { ok: true, items: [expect.objectContaining({ id: 'a1', xp: 100 })] },
    });

    expect(sdk.data?.setItem).toHaveBeenCalledWith('save', 'level=5;name=Việt');
    expect(byReq('d_get1')).toMatchObject({
      method: 'OnStringResponse',
      payload: { ok: true, hasValue: true, value: 'level=5;name=Việt' },
    });
    expect(byReq('d_get2')).toMatchObject({
      method: 'OnStringResponse',
      payload: { ok: true, hasValue: false, value: '' },
    });
    expect(byReq('d_rm')).toMatchObject({ method: 'OnVoidResponse', payload: { ok: true } });
    expect(byReq('d_clr')).toMatchObject({ method: 'OnVoidResponse', payload: { ok: true } });

    expect(sdk.leaderboard?.getTop).toHaveBeenCalledWith('highscores', { limit: 5 });
    expect(byReq('lb_1')).toMatchObject({
      method: 'OnLeaderboardSubmitResponse',
      payload: { ok: true, rank: 3, score: 500 },
    });
    expect(byReq('lb_2')).toMatchObject({
      method: 'OnLeaderboardListResponse',
      payload: { ok: true, entries: [expect.objectContaining({ rank: 1, username: 'Ace', score: 999 })] },
    });
    expect(byReq('lb_3')).toMatchObject({
      method: 'OnLeaderboardListResponse',
      payload: { ok: true, entries: [expect.objectContaining({ rank: 3, username: 'Me', score: 500 })] },
    });

    // Null pointer safety: readStr(0) must never invoke UTF8ToString(0).
    h.fns.GPSDK_Data_GetItem(0, go, h.allocInput('null_key'));
    expect(byReq('null_key')).toMatchObject({
      method: 'OnStringResponse',
      payload: { ok: false, error: 'Data key is required' },
    });
    expect(h.UTF8ToString).not.toHaveBeenCalledWith(0);
  });
});
