import {
  MAX_ERROR_EVENTS_PER_MINUTE, exactHttpOrigin, gameMessage, leaderboardEntry, message, settings as settingsSchema,
  systemInfo as systemInfoSchema, type GameErrorReport, type GameEvent, type LeaderboardEntry, type MessageTarget, type Settings,
  type SystemInfo, type WindowMessage,
} from '@gp/protocol';
import * as z from 'zod/mini';
import { respondToAuth, type BridgeAuth } from './auth';
import { respondToAchievements, type BridgeAchievements } from './achievements';
import type { createAdController } from './ads';
import type { createBannerController } from './banner';

export interface BridgeData {
  getItem: (key: string) => Promise<{ synced: boolean; value: string | null }>;
  setItem: (key: string, value: string) => Promise<{ synced: boolean; error?: 'limitExceeded' | 'invalid' | 'other' }>;
  removeItem: (key: string) => Promise<{ synced: boolean; error?: 'limitExceeded' | 'invalid' | 'other' }>;
  clear: () => Promise<{ synced: boolean; error?: 'limitExceeded' | 'invalid' | 'other' }>;
}

export interface BridgeLeaderboard {
  submitScore: (boardId: string, score: number) => Promise<{ entry: LeaderboardEntry | null; error?: 'unauthenticated' | 'notFound' | 'outOfRange' | 'other' }>;
  getTop: (boardId: string, limit?: number) => Promise<{ entries: LeaderboardEntry[]; error?: 'unauthenticated' | 'notFound' | 'other' }>;
  getAround: (boardId: string) => Promise<{ entries: LeaderboardEntry[]; error?: 'unauthenticated' | 'notFound' | 'other' }>;
}

const dataGetResponse = z.object({ value: z.unknown() });
const lbSubmitResponse = z.object({ entry: leaderboardEntry });
const lbEntriesResponse = z.object({ entries: z.array(leaderboardEntry) });

export function createPortalData(gameId: string): BridgeData {
  const base = `/api/data/${encodeURIComponent(gameId)}`;
  return {
    async getItem(key) {
      const response = await fetch(`${base}/${encodeURIComponent(key)}`, { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
      if (response.status === 401) return { synced: false, value: null };
      if (!response.ok) throw new Error('Could not read cloud data');
      const { value } = dataGetResponse.parse(await response.json());
      if (value === null || value === undefined) return { synced: true, value: null };
      return { synced: true, value: typeof value === 'string' ? value : JSON.stringify(value) };
    },
    async setItem(key, value) {
      const response = await fetch(`${base}/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ value }),
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 401) return { synced: false };
      if (response.status === 413) return { synced: true, error: 'limitExceeded' };
      if (response.status === 400) return { synced: true, error: 'invalid' };
      return response.ok ? { synced: true } : { synced: true, error: 'other' };
    },
    async removeItem(key) {
      const response = await fetch(`${base}/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 401) return { synced: false };
      return response.ok ? { synced: true } : { synced: true, error: 'other' };
    },
    async clear() {
      const response = await fetch(base, {
        method: 'DELETE',
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 401) return { synced: false };
      return response.ok ? { synced: true } : { synced: true, error: 'other' };
    },
  };
}

export function createPortalLeaderboard(gameId: string): BridgeLeaderboard {
  const base = `/api/leaderboard/${encodeURIComponent(gameId)}`;
  return {
    async submitScore(boardId, score) {
      const response = await fetch(`${base}/${encodeURIComponent(boardId)}/score`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ score }),
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 401) return { entry: null, error: 'unauthenticated' };
      if (response.status === 404) return { entry: null, error: 'notFound' };
      if (response.status === 400) return { entry: null, error: 'outOfRange' };
      if (!response.ok) return { entry: null, error: 'other' };
      return { entry: lbSubmitResponse.parse(await response.json()).entry };
    },
    async getTop(boardId, limit = 10) {
      const response = await fetch(`${base}/${encodeURIComponent(boardId)}/top?limit=${encodeURIComponent(String(limit))}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 404) return { entries: [], error: 'notFound' };
      if (!response.ok) return { entries: [], error: 'other' };
      return { entries: lbEntriesResponse.parse(await response.json()).entries };
    },
    async getAround(boardId) {
      const response = await fetch(`${base}/${encodeURIComponent(boardId)}/around`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 401) return { entries: [], error: 'unauthenticated' };
      if (response.status === 404) return { entries: [], error: 'notFound' };
      if (!response.ok) return { entries: [], error: 'other' };
      return { entries: lbEntriesResponse.parse(await response.json()).entries };
    },
  };
}

export function acceptReady(event: WindowMessage, origin: string, source: unknown) {
  if (event.origin === 'null' || event.origin !== origin || !source || event.source !== source || event.ports.length !== 0) return false;
  return gameMessage.safeParse(event.data).data?.type === 'sdk.ready';
}

function normalizeSettings(value: Settings) {
  const parsed = settingsSchema.parse(value);
  return { muteAudio: parsed.muteAudio, disableChat: parsed.disableChat ?? false };
}

export function createHostBridge({
  host, frame, gameOrigin, ads, systemInfo, onGameEvent, onGameError, onLaunch, auth, achievements, data, leaderboard, banner,
  initialSettings = { muteAudio: false },
}: {
  host: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  frame: () => MessageTarget | null;
  gameOrigin: string;
  ads: ReturnType<typeof createAdController>;
  systemInfo: SystemInfo;
  onGameEvent?: (event: GameEvent | 'init') => void;
  /** Uncaught game errors, capped at 10 per rolling minute on the portal side too. */
  onGameError?: (error: GameErrorReport) => void;
  /** The first loadingStart→loadingStop duration reported by the game. */
  onLaunch?: (ms: number) => void;
  initialSettings?: Settings;
  auth?: BridgeAuth;
  achievements?: BridgeAchievements;
  data?: BridgeData;
  leaderboard?: BridgeLeaderboard;
  banner?: ReturnType<typeof createBannerController>;
}) {
  const origin = exactHttpOrigin(gameOrigin);
  const info = systemInfoSchema.parse(systemInfo);
  let settings = normalizeSettings(initialSettings);
  let port: MessagePort | undefined;
  let initialized = false;
  let launchReported = false;
  let unsubscribe: (() => void) | undefined;
  const errorTimes: number[] = [];

  function acceptError() {
    const now = Date.now();
    while (errorTimes.length && now - errorTimes[0] >= 60_000) errorTimes.shift();
    if (errorTimes.length >= MAX_ERROR_EVENTS_PER_MINUTE) return false;
    errorTimes.push(now);
    return true;
  }

  async function handle({ data: rawData }: MessageEvent) {
    const request = gameMessage.safeParse(rawData).data;
    if (!request || !port) return;
    const { type, id } = request;
    if (type === 'sdk.init') {
      if (!initialized) {
        onGameEvent?.('init');
        banner?.setGameState('init');
        unsubscribe = auth?.subscribe((user) => port?.postMessage(message('auth.changed', { user })));
      }
      initialized = true;
      port.postMessage(message('sdk.initialized', { systemInfo: info, settings, ...(auth && { userAccountAvailable: true }) }, id));
      return;
    }
    if (!initialized) return;

    const activePort = port;
    switch (type) {
      case 'user.get':
      case 'user.prompt':
      case 'user.token':
      case 'user.linkPrompt': {
        const response = await respondToAuth(request, auth);
        if (port === activePort) activePort.postMessage(response);
        break;
      }
      case 'achievements.unlock':
      case 'achievements.progress':
      case 'achievements.list': {
        const response = await respondToAchievements(request, achievements);
        if (port === activePort) activePort.postMessage(response);
        break;
      }
      case 'game.event':
        onGameEvent?.(request.payload.event);
        banner?.setGameState(request.payload.event);
        port.postMessage(message('game.ack', {}, id));
        break;
      case 'game.error':
        if (acceptError()) onGameError?.(request.payload);
        port.postMessage(message('game.ack', {}, id));
        break;
      case 'game.launch':
        if (!launchReported) {
          launchReported = true;
          onLaunch?.(request.payload.ms);
        }
        port.postMessage(message('game.ack', {}, id));
        break;
      case 'ad.hasAdblock':
        port.postMessage(message('ad.adblock', { detected: ads.hasAdblock() }, id));
        break;
      case 'ad.request': {
        const result = await ads.show(request.payload.placement, () => port?.postMessage(message('ad.started', {}, id)));
        port?.postMessage(result ? message('ad.error', { code: result }, id) : message('ad.finished', {}, id));
        break;
      }
      case 'data.get': {
        const result = data
          ? await data.getItem(request.payload.key).catch(() => ({ synced: false, value: null }))
          : { synced: false, value: null };
        if (port === activePort) activePort.postMessage(message('data.value', result, id));
        break;
      }
      case 'data.set': {
        const result = data
          ? await data.setItem(request.payload.key, request.payload.value).catch(() => ({ synced: true, error: 'other' as const }))
          : { synced: false };
        if (port === activePort) activePort.postMessage(message('data.ack', result, id));
        break;
      }
      case 'data.remove': {
        const result = data
          ? await data.removeItem(request.payload.key).catch(() => ({ synced: true, error: 'other' as const }))
          : { synced: false };
        if (port === activePort) activePort.postMessage(message('data.ack', result, id));
        break;
      }
      case 'data.clear': {
        const result = data
          ? await data.clear().catch(() => ({ synced: true, error: 'other' as const }))
          : { synced: false };
        if (port === activePort) activePort.postMessage(message('data.ack', result, id));
        break;
      }
      case 'leaderboard.submit': {
        const result = leaderboard
          ? await leaderboard.submitScore(request.payload.boardId, request.payload.score)
            .catch(() => ({ entry: null, error: 'other' as const }))
          : { entry: null, error: 'unauthenticated' as const };
        if (port === activePort) activePort.postMessage(message('leaderboard.submitted', result, id));
        break;
      }
      case 'leaderboard.top': {
        const result = leaderboard
          ? await leaderboard.getTop(request.payload.boardId, request.payload.limit)
            .catch(() => ({ entries: [], error: 'other' as const }))
          : { entries: [], error: 'notFound' as const };
        if (port === activePort) activePort.postMessage(message('leaderboard.entries', result, id));
        break;
      }
      case 'leaderboard.around': {
        const result = leaderboard
          ? await leaderboard.getAround(request.payload.boardId)
            .catch(() => ({ entries: [], error: 'other' as const }))
          : { entries: [], error: 'unauthenticated' as const };
        if (port === activePort) activePort.postMessage(message('leaderboard.entries', result, id));
        break;
      }
      case 'banner.request': {
        const result = banner ? banner.request(request.payload) : { shown: false as const, reason: 'unavailable' as const };
        port.postMessage(message('banner.result', result, id));
        break;
      }
      case 'banner.clear':
        banner?.clear(request.payload.id);
        port.postMessage(message('banner.cleared', {}, id));
        break;
      case 'banner.clearAll':
        banner?.clearAll();
        port.postMessage(message('banner.cleared', {}, id));
        break;
    }
  }

  function onReady(raw: Event) {
    const event = raw as MessageEvent;
    const target = frame();
    if (port || !target || !acceptReady(event, origin, target)) return;

    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => void handle(event);
    // Remove the global listener after transferring one port for this frame.
    target.postMessage(message('sdk.handshake', {}, event.data.id), origin, [channel.port2]);
    port = channel.port1;
    host.removeEventListener('message', onReady);
  }

  host.addEventListener('message', onReady);

  return {
    setSettings(value: Settings) {
      settings = normalizeSettings(value);
      if (initialized) port?.postMessage(message('settings.changed', settings));
    },
    close() {
      host.removeEventListener('message', onReady);
      unsubscribe?.();
      unsubscribe = undefined;
      port?.close();
      port = undefined;
      ads.cancel();
      banner?.clearAll();
    },
  };
}
