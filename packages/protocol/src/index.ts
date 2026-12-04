import { z } from 'zod';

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
export const gameUser = z.strictObject({ id: z.string().min(1).max(128), username: z.string().min(1).max(64) });
export type GameUser = z.infer<typeof gameUser>;
export const settings = z.strictObject({ muteAudio: z.boolean(), disableChat: z.boolean().optional() });
export const accountLinkResponse = z.enum(['yes', 'no']);
export const gameErrorReport = z.strictObject({
  kind: z.enum(['error', 'unhandledrejection']),
  message: z.string().max(MAX_ERROR_MESSAGE_LENGTH),
  source: z.string().max(MAX_ERROR_SOURCE_LENGTH).optional(),
  line: z.number().int().min(0).optional(),
  col: z.number().int().min(0).optional(),
  stack: z.string().max(MAX_ERROR_STACK_LENGTH).optional(),
});
export const gameLaunchReport = z.strictObject({ ms: z.number().int().min(0).max(MAX_LAUNCH_MS) });
export const systemInfo = z.strictObject({
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  locale: z.string().min(1).max(35),
  device: z.enum(['desktop', 'mobile', 'tablet']),
  applicationType: z.literal('browser'),
});
export const achievementId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
export const achievementProgressValue = z.number().int().min(0).max(1_000_000_000);
export const achievementLocalizedText = z.strictObject({ en: z.string(), vi: z.string() });
export const achievementItem = z.strictObject({
  id: achievementId,
  name: achievementLocalizedText,
  description: achievementLocalizedText.nullable().optional(),
  xp: z.number().int().min(10).max(500),
  progress: z.number().int().min(0),
  target: z.number().int().min(1).nullable().optional(),
  unlocked: z.boolean(),
  unlockedAt: z.string().nullable(),
});
export const achievementUnlockResult = z.strictObject({
  id: achievementId,
  unlocked: z.boolean(),
  newlyUnlocked: z.boolean(),
  xpAwarded: z.number().int().min(0),
  achievement: achievementItem.nullable(),
});
export const achievementProgressResult = z.strictObject({
  id: achievementId,
  progress: z.number().int().min(0),
  unlocked: z.boolean(),
  newlyUnlocked: z.boolean(),
  xpAwarded: z.number().int().min(0),
  achievement: achievementItem.nullable(),
});
export const dataKey = z.string().min(1).max(128);
export const dataValue = z.string().max(MAX_DATA_BYTES);
export const boardId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
export const leaderboardEntry = z.strictObject({
  rank: z.number().int().min(1),
  userId: z.string().min(1).max(128),
  username: z.string().min(1).max(64),
  name: z.string().min(1).max(128).optional(),
  score: z.number().finite(),
});
export const bannerRequest = z.strictObject({
  id: z.string().min(1).max(64),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
}).refine(({ width, height }) => isAllowedBannerSize(width, height), 'Unsupported banner size');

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
function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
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
  envelope('leaderboard.submit', z.strictObject({ boardId, score: z.number().finite() })),
  envelope('leaderboard.top', z.strictObject({ boardId, limit: z.number().int().min(1).max(100).optional() })),
  envelope('leaderboard.around', z.strictObject({ boardId })),
  envelope('banner.request', bannerRequest),
  envelope('banner.clear', z.strictObject({ id: z.string().min(1).max(64) })),
  envelope('banner.clearAll', empty),
]);

export const hostMessage = z.discriminatedUnion('type', [
  envelope('sdk.handshake', empty),
  envelope('sdk.initialized', z.strictObject({ systemInfo, settings, userAccountAvailable: z.boolean().optional() })),
  envelope('game.ack', empty),
  envelope('ad.started', empty),
  envelope('ad.finished', empty),
  envelope('ad.error', z.strictObject({ code: adError })),
  envelope('ad.adblock', z.strictObject({ detected: z.boolean() })),
  envelope('settings.changed', settings),
  envelope('user.current', z.strictObject({ user: gameUser.nullable() })),
  envelope('user.prompted', z.strictObject({ opened: z.boolean() })),
  envelope('user.issued', z.strictObject({ token: z.string().min(1).max(4096).nullable() })),
  envelope('auth.changed', z.strictObject({ user: gameUser.nullable() })),
  envelope('user.linkResult', z.strictObject({ response: accountLinkResponse })),
  envelope('achievements.unlocked', achievementUnlockResult),
  envelope('achievements.progressed', achievementProgressResult),
  envelope('achievements.listed', z.strictObject({ achievements: z.array(achievementItem) })),
  envelope('data.value', z.strictObject({ value: z.string().nullable(), synced: z.boolean() })),
  envelope('data.ack', z.strictObject({ synced: z.boolean(), error: z.enum(['limitExceeded', 'invalid', 'other']).optional() })),
  envelope('leaderboard.submitted', z.strictObject({
    entry: leaderboardEntry.nullable(),
    error: z.enum(['unauthenticated', 'notFound', 'outOfRange', 'other']).optional(),
  })),
  envelope('leaderboard.entries', z.strictObject({
    entries: z.array(leaderboardEntry),
    error: z.enum(['unauthenticated', 'notFound', 'other']).optional(),
  })),
  envelope('banner.result', z.strictObject({
    shown: z.boolean(),
    reason: z.enum(['gameplayActive', 'invalidSize', 'unavailable']).optional(),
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
