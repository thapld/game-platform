import { MAX_LAUNCH_MS, adError, message, type AdError, type AdPlacement, type GameEvent, type MessageTarget, type Settings, type SystemInfo } from '@gp/protocol';
import { createBannerModule } from './banner.js';
import { connect } from './connection.js';
import { installErrorCapture } from './errors.js';
import { createDataModule, type StorageLike } from './data.js';
import { createLeaderboardModule } from './leaderboard.js';
import { createUserModule } from './user.js';
import { createAchievementsModule } from './achievements.js';
import { AdRequestError, createRpc } from './rpc.js';

export { createRpc } from './rpc.js';

export type GameSettings = Required<Settings>;

function normalizeSettings(value: Settings): GameSettings {
  return { muteAudio: value.muteAudio, disableChat: value.disableChat ?? false };
}

interface AdCallbacks {
  adStarted?: () => void;
  adFinished?: () => void;
  adError?: (code: AdError) => void;
}

export function createSdk({
  url, locale, host, portalOrigin, parent, report, storage,
}: {
  url: URL;
  locale: string;
  host: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  portalOrigin?: string;
  parent?: MessageTarget;
  report?: (event: string) => void;
  storage?: StorageLike;
}) {
  let environment: 'local' | 'portal' | 'disabled' = 'disabled';
  let info: SystemInfo | undefined;
  let settings: GameSettings = { muteAudio: false, disableChat: false };
  let initialization: Promise<void> | undefined;
  let rpc: ReturnType<typeof createRpc> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let gameplayActive = false;
  let loadingStartedAt: number | undefined;
  let launchReported = false;
  const listeners = new Set<(value: GameSettings) => void>();
  const forcedLocal = url.searchParams.get('useLocalSdk') === 'true';
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  const simulatedError = adError.safeParse(url.searchParams.get('ad_error')).data;

  const userModule = createUserModule({ url, assertEnabled, connection: () => rpc });
  const achievementsModule = createAchievementsModule({ assertEnabled, connection: () => rpc, report });
  const dataModule = createDataModule({ assertEnabled, connection: () => rpc, storage, report });
  const leaderboardModule = createLeaderboardModule({ assertEnabled, connection: () => rpc, report });
  const bannerModule = createBannerModule({
    assertEnabled,
    connection: () => rpc,
    isGameplayActive: () => gameplayActive,
    report,
  });

  function updateSettings(value: Settings) {
    const next = normalizeSettings(value);
    if (settings.muteAudio === next.muteAudio && settings.disableChat === next.disableChat) return;
    settings = next;
    for (const listener of listeners) listener({ ...next });
  }

  function captureErrors() {
    installErrorCapture(host, (error) => {
      if (rpc) void rpc.request(message('game.error', error), 'game.ack').catch(() => undefined);
      else report?.(`error (${error.kind}): ${error.message}`);
    });
  }

  async function initialize() {
    const port = !forcedLocal && parent && portalOrigin ? await connect(host, parent, portalOrigin) : undefined;
    if (port) {
      const connection = createRpc(port, undefined, updateSettings, userModule.update);
      try {
        const initial = await connection.request(message('sdk.init', {}), 'sdk.initialized');
        rpc = connection;
        info = initial.systemInfo;
        settings = normalizeSettings(initial.settings);
        userModule.setAvailable(initial.userAccountAvailable ?? false);
        environment = 'portal';
        captureErrors();
        return;
      } catch (error) {
        connection.close();
        throw error;
      }
    }
    if (forcedLocal || isLocal) {
      info = { countryCode: 'ZZ', locale, device: 'desktop', applicationType: 'browser' };
      settings = {
        muteAudio: url.searchParams.get('mute_audio') === 'true',
        disableChat: url.searchParams.get('disable_chat') === 'true',
      };
      userModule.useLocal();
      environment = 'local';
      captureErrors();
      report?.('init');
      return;
    }
    throw new Error('Game SDK is disabled outside a trusted portal or local mode');
  }

  function assertEnabled() {
    if (environment === 'disabled') throw new Error('Game SDK is disabled or has not been initialized');
  }

  async function sendEvent(event: GameEvent) {
    if (rpc) await rpc.request(message('game.event', { event }), 'game.ack');
    else report?.(event);
  }

  function reportLaunch(ms: number) {
    if (rpc) void rpc.request(message('game.launch', { ms }), 'game.ack').catch(() => undefined);
    else report?.(`launch (${ms} ms)`);
  }

  function gameEvent(event: GameEvent) {
    assertEnabled();
    if (event === 'loadingStart') loadingStartedAt ??= performance.now();
    if (event === 'loadingStop' && loadingStartedAt !== undefined && !launchReported) {
      launchReported = true;
      const ms = Math.round(performance.now() - loadingStartedAt);
      const sent = sendEvent(event);
      if (ms >= 0 && ms <= MAX_LAUNCH_MS) reportLaunch(ms);
      return sent;
    }
    if (event === 'gameplayStart') {
      gameplayActive = true;
      if (!heartbeat) {
        heartbeat = setInterval(() => { void sendEvent('heartbeat').catch(() => undefined); }, 30_000);
      }
    }
    if (event === 'gameplayStop') {
      gameplayActive = false;
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    return sendEvent(event);
  }

  return {
    init: () => initialization ??= initialize(),
    get environment() { return environment; },
    get systemInfo() {
      assertEnabled();
      return { ...info! };
    },
    user: userModule.api,
    achievements: achievementsModule.api,
    data: dataModule,
    leaderboard: leaderboardModule,
    banner: bannerModule,
    game: {
      loadingStart: () => gameEvent('loadingStart'),
      loadingStop: () => gameEvent('loadingStop'),
      gameplayStart: () => gameEvent('gameplayStart'),
      gameplayStop: () => gameEvent('gameplayStop'),
      happytime: () => gameEvent('happytime'),
      get settings() {
        assertEnabled();
        return { ...settings };
      },
      addSettingsChangeListener(listener: (value: GameSettings) => void) {
        assertEnabled();
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    ad: {
      async requestAd(placement: AdPlacement, callbacks: AdCallbacks = {}) {
        assertEnabled();
        if (placement !== 'midgame' && placement !== 'rewarded') throw new Error('Invalid ad placement');
        if (rpc) {
          try {
            await rpc.request(message('ad.request', { placement }), 'ad.finished', callbacks.adStarted);
          } catch (error) {
            callbacks.adError?.(error instanceof AdRequestError ? error.code : 'other');
            return;
          }
        } else {
          report?.(`ad.request (${placement})`);
          if (simulatedError) {
            callbacks.adError?.(simulatedError);
            return;
          }
          callbacks.adStarted?.();
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        callbacks.adFinished?.();
      },
      async hasAdblock() {
        assertEnabled();
        if (!rpc) return url.searchParams.get('adblock') === 'true';
        const payload = await rpc.request(message('ad.hasAdblock', {}), 'ad.adblock');
        return payload.detected;
      },
    },
  };
}
