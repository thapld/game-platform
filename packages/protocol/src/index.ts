// The namespace import lets esbuild retain only the Zod Mini validators used by the SDK.
import * as z from 'zod/mini';

export const REQUEST_TIMEOUT_MS = 10_000;
export const AD_COMPLETION_TIMEOUT_MS = 180_000;
export const ACCOUNT_LINK_TIMEOUT_MS = 300_000;
export const MAX_ERROR_MESSAGE_LENGTH = 500;
export const MAX_ERROR_SOURCE_LENGTH = 500;
export const MAX_ERROR_STACK_LENGTH = 2_000;
export const MAX_ERROR_EVENTS_PER_MINUTE = 10;
export const MAX_LAUNCH_MS = 3_600_000;
export const MAX_DATA_BYTES = 1_048_576;
export const BANNER_SIZES = ['300x250', '728x90', '320x50', '300x600'] as const;
export type BannerSize = (typeof BANNER_SIZES)[number];

export function isAllowedBannerSize(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height)
    && (BANNER_SIZES as readonly string[]).includes(`${width}x${height}`);
}

export const gameEvent = z.enum(['loadingStart', 'loadingStop', 'gameplayStart', 'gameplayStop', 'happytime', 'heartbeat']);
export const adPlacement = z.enum(['midgame', 'rewarded']);
export const adError = z.enum(['adsDisabled', 'unfilled', 'adblock', 'adCooldown', 'other']);
export const gameUser = z.strictObject({ id: z.string().check(z.minLength(1), z.maxLength(128)), username: z.string().check(z.minLength(1), z.maxLength(64)) });
export type GameUser = z.infer<typeof gameUser>;
export const settings = z.strictObject({ muteAudio: z.boolean(), disableChat: z.optional(z.boolean()) });
export const accountLinkResponse = z.enum(['yes', 'no']);
export const gameErrorReport = z.strictObject({
  kind: z.enum(['error', 'unhandledrejection']),
  message: z.string().check(z.maxLength(MAX_ERROR_MESSAGE_LENGTH)),
  source: z.optional(z.string().check(z.maxLength(MAX_ERROR_SOURCE_LENGTH))),
  line: z.optional(z.int().check(z.minimum(0))),
  col: z.optional(z.int().check(z.minimum(0))),
  stack: z.optional(z.string().check(z.maxLength(MAX_ERROR_STACK_LENGTH))),
});
export const gameLaunchReport = z.strictObject({ ms: z.int().check(z.minimum(0), z.maximum(MAX_LAUNCH_MS)) });
export const systemInfo = z.strictObject({
  countryCode: z.string().check(z.regex(/^[A-Z]{2}$/)),
  locale: z.string().check(z.minLength(1), z.maxLength(35)),
  device: z.enum(['desktop', 'mobile', 'tablet']),
  applicationType: z.literal('browser'),
});
export const achievementId = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/));
export const achievementProgressValue = z.int().check(z.minimum(0), z.maximum(1_000_000_000));
export const achievementLocalizedText = z.strictObject({ en: z.string(), vi: z.string() });
export const achievementItem = z.strictObject({
  id: achievementId,
  name: achievementLocalizedText,
  description: z.optional(z.nullable(achievementLocalizedText)),
  xp: z.int().check(z.minimum(10), z.maximum(500)),
  progress: z.int().check(z.minimum(0)),
  target: z.optional(z.nullable(z.int().check(z.minimum(1)))),
  unlocked: z.boolean(),
  unlockedAt: z.nullable(z.string()),
});
export const achievementUnlockResult = z.strictObject({
  id: achievementId,
  unlocked: z.boolean(),
  newlyUnlocked: z.boolean(),
  xpAwarded: z.int().check(z.minimum(0)),
  achievement: z.nullable(achievementItem),
});
export const achievementProgressResult = z.strictObject({
  id: achievementId,
  progress: z.int().check(z.minimum(0)),
  unlocked: z.boolean(),
  newlyUnlocked: z.boolean(),
  xpAwarded: z.int().check(z.minimum(0)),
  achievement: z.nullable(achievementItem),
});
export const dataKey = z.string().check(z.minLength(1), z.maxLength(128));
export const dataValue = z.string().check(z.maxLength(MAX_DATA_BYTES));
export const boardId = z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/));
export const leaderboardEntry = z.strictObject({
  rank: z.int().check(z.minimum(1)),
  userId: z.string().check(z.minLength(1), z.maxLength(128)),
  username: z.string().check(z.minLength(1), z.maxLength(64)),
  name: z.optional(z.string().check(z.minLength(1), z.maxLength(128))),
  score: z.number(),
});
export const bannerRequest = z.strictObject({
  id: z.string().check(z.minLength(1), z.maxLength(64)),
  width: z.int().check(z.positive()),
  height: z.int().check(z.positive()),
  x: z.optional(z.number()),
  y: z.optional(z.number()),
}).check(z.refine(({ width, height }) => isAllowedBannerSize(width, height), 'Unsupported banner size'));

export type GameEvent = z.infer<typeof gameEvent>;
export type AdPlacement = z.infer<typeof adPlacement>;
export type AdError = z.infer<typeof adError>;
export type Settings = z.infer<typeof settings>;
export type AccountLinkResponse = z.infer<typeof accountLinkResponse>;
export type GameErrorReport = z.infer<typeof gameErrorReport>;
export type GameLaunchReport = z.infer<typeof gameLaunchReport>;
export type SystemInfo = z.infer<typeof systemInfo>;
export type AchievementItem = z.infer<typeof achievementItem>;
export type AchievementUnlockResult = z.infer<typeof achievementUnlockResult>;
export type AchievementProgressResult = z.infer<typeof achievementProgressResult>;
export type LeaderboardEntry = z.infer<typeof leaderboardEntry>;
export type BannerRequest = z.infer<typeof bannerRequest>;

const empty = z.strictObject({});
function envelope<T extends string, P extends z.ZodMiniType>(type: T, payload: P) {
  return z.strictObject({ v: z.literal(1), id: z.uuid(), type: z.literal(type), payload });
}

export const gameMessage = z.discriminatedUnion('type', [
  envelope('sdk.ready', empty),
  envelope('sdk.init', empty),
  envelope('game.event', z.strictObject({ event: gameEvent })),
  envelope('game.error', gameErrorReport),
  envelope('game.launch', gameLaunchReport),
  envelope('ad.request', z.strictObject({ placement: adPlacement })),
  envelope('ad.hasAdblock', empty),
  envelope('user.get', empty),
  envelope('user.prompt', empty),
  envelope('user.token', empty),
  envelope('user.linkPrompt', empty),
  envelope('achievements.unlock', z.strictObject({ id: achievementId })),
  envelope('achievements.progress', z.strictObject({ id: achievementId, value: achievementProgressValue })),
  envelope('achievements.list', empty),
  envelope('data.get', z.strictObject({ key: dataKey })),
  envelope('data.set', z.strictObject({ key: dataKey, value: dataValue })),
  envelope('data.remove', z.strictObject({ key: dataKey })),
  envelope('data.clear', empty),
  envelope('leaderboard.submit', z.strictObject({ boardId, score: z.number() })),
  envelope('leaderboard.top', z.strictObject({ boardId, limit: z.optional(z.int().check(z.minimum(1), z.maximum(100))) })),
  envelope('leaderboard.around', z.strictObject({ boardId })),
  envelope('banner.request', bannerRequest),
  envelope('banner.clear', z.strictObject({ id: z.string().check(z.minLength(1), z.maxLength(64)) })),
  envelope('banner.clearAll', empty),
]);

export const hostMessage = z.discriminatedUnion('type', [
  envelope('sdk.handshake', empty),
  envelope('sdk.initialized', z.strictObject({ systemInfo, settings, userAccountAvailable: z.optional(z.boolean()) })),
  envelope('game.ack', empty),
  envelope('ad.started', empty),
  envelope('ad.finished', empty),
  envelope('ad.error', z.strictObject({ code: adError })),
  envelope('ad.adblock', z.strictObject({ detected: z.boolean() })),
  envelope('settings.changed', settings),
  envelope('user.current', z.strictObject({ user: z.nullable(gameUser) })),
  envelope('user.prompted', z.strictObject({ opened: z.boolean() })),
  envelope('user.issued', z.strictObject({ token: z.nullable(z.string().check(z.minLength(1), z.maxLength(4096))) })),
  envelope('auth.changed', z.strictObject({ user: z.nullable(gameUser) })),
  envelope('user.linkResult', z.strictObject({ response: accountLinkResponse })),
  envelope('achievements.unlocked', achievementUnlockResult),
  envelope('achievements.progressed', achievementProgressResult),
  envelope('achievements.listed', z.strictObject({ achievements: z.array(achievementItem) })),
  envelope('data.value', z.strictObject({ value: z.nullable(z.string()), synced: z.boolean() })),
  envelope('data.ack', z.strictObject({ synced: z.boolean(), error: z.optional(z.enum(['limitExceeded', 'invalid', 'other'])) })),
  envelope('leaderboard.submitted', z.strictObject({
    entry: z.nullable(leaderboardEntry),
    error: z.optional(z.enum(['unauthenticated', 'notFound', 'outOfRange', 'other'])),
  })),
  envelope('leaderboard.entries', z.strictObject({
    entries: z.array(leaderboardEntry),
    error: z.optional(z.enum(['unauthenticated', 'notFound', 'other'])),
  })),
  envelope('banner.result', z.strictObject({
    shown: z.boolean(),
    reason: z.optional(z.enum(['gameplayActive', 'invalidSize', 'unavailable'])),
  })),
  envelope('banner.cleared', empty),
]);

export type GameMessage = z.infer<typeof gameMessage>;
export type HostMessage = z.infer<typeof hostMessage>;

export function message<T extends (GameMessage | HostMessage)['type']>(
  type: T,
  payload: Extract<GameMessage | HostMessage, { type: T }>['payload'],
  id: string = crypto.randomUUID(),
): { v: 1; id: string; type: T; payload: typeof payload } {
  return { v: 1, id, type, payload };
}

export interface MessageTarget {
  postMessage(data: unknown, targetOrigin: string, transfer?: Transferable[]): void;
}

export interface WindowMessage {
  origin: string;
  source: unknown;
  data: unknown;
  ports: readonly MessagePort[];
}

export function exactHttpOrigin(value: string) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || value !== url.origin) {
    throw new Error('Expected an exact HTTP(S) origin');
  }
  return url.origin;
}
