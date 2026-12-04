import { createGameHandler, type GameStore } from '@gp/hosting';

interface R2Object { size: number }
interface R2Body extends R2Object {
  body: ReadableStream<Uint8Array>;
  json(): Promise<unknown>;
}

export interface Env {
  GAME_BUILDS: {
    get(key: string): Promise<R2Body | null>;
    head(key: string): Promise<R2Object | null>;
  };
  PORTAL_ORIGIN: string;
  API_ORIGIN: string;
  SDK_URL: string;
  GAME_ORIGIN_PATTERN: string;
  GAME_PREVIEW_SECRET?: string;
}

export default {
  async fetch(request: Request, env: Env) {
    const bucket = env.GAME_BUILDS;
    const store: GameStore = {
      async manifest(key) {
        const object = await bucket.get(key);
        return object ? object.json().catch(() => null) : null;
      },
      async asset(key, head) {
        if (head) {
          const object = await bucket.head(key);
          return object ? { body: null, size: object.size } : null;
        }
        const object = await bucket.get(key);
        return object ? { body: object.body, size: object.size } : null;
      },
    };

    try {
      const handleGame = createGameHandler(store, {
        portalOrigin: env.PORTAL_ORIGIN,
        apiOrigin: env.API_ORIGIN,
        sdkUrl: env.SDK_URL,
        gameOriginPattern: env.GAME_ORIGIN_PATTERN,
        previewSecret: env.GAME_PREVIEW_SECRET,
      });
      return await handleGame(request);
    } catch (error) {
      console.error(error);
      return new Response(null, { status: 502 });
    }
  },
};
