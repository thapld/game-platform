import { adError, message, type AdError, type AdPlacement, type GameEvent, type MessageTarget, type Settings, type SystemInfo } from '@gp/protocol';
import { createBannerModule } from './banner.js';
import { connect } from './connection.js';
import { createDataModule, type StorageLike } from './data.js';
import { createLeaderboardModule } from './leaderboard.js';
import { createUserModule } from './user.js';
import { createAchievementsModule } from './achievements.js';
import { AdRequestError, createRpc } from './rpc.js';

export { createRpc } from './rpc.js';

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
  let settings: Settings = { muteAudio: false };
  let initialization: Promise<void> | undefined;
  let rpc: ReturnType<typeof createRpc> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let gameplayActive = false;
  const listeners = new Set<(value: Settings) => void>();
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
    if (settings.muteAudio === value.muteAudio) return;
    settings = value;
    for (const listener of listeners) listener({ ...value });
  }

  async function initialize() {
    const port = !forcedLocal && parent && portalOrigin ? await connect(host, parent, portalOrigin) : undefined;
    if (port) {
      const connection = createRpc(port, undefined, updateSettings, userModule.update);
      try {
        const initial = await connection.request(message('sdk.init', {}), 'sdk.initialized');
        rpc = connection;
        info = initial.systemInfo;
        settings = initial.settings;
        userModule.setAvailable(initial.userAccountAvailable ?? false);
        environment = 'portal';
        return;
      } catch (error) {
        connection.close();
        throw error;
      }
    }
    if (forcedLocal || isLocal) {
      info = { countryCode: 'ZZ', locale, device: 'desktop', applicationType: 'browser' };
      settings = { muteAudio: url.searchParams.get('mute_audio') === 'true' };
      userModule.useLocal();
      environment = 'local';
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

  function gameEvent(event: GameEvent) {
    assertEnabled();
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
      addSettingsChangeListener(listener: (value: Settings) => void) {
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
