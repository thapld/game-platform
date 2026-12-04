import {
  achievementId,
  achievementProgressValue,
  message,
  type AchievementItem,
  type AchievementProgressResult,
  type AchievementUnlockResult,
} from '@gp/protocol';
import type { createRpc } from './rpc.js';

export function createAchievementsModule({
  assertEnabled,
  connection,
  report,
}: {
  assertEnabled: () => void;
  connection: () => ReturnType<typeof createRpc> | undefined;
  report?: (event: string) => void;
}) {
  const localStore = new Map<string, AchievementItem>();

  return {
    api: {
      async unlock(id: string): Promise<AchievementUnlockResult> {
        assertEnabled();
        const parsedId = achievementId.safeParse(id);
        if (!parsedId.success) throw new Error('Invalid achievement ID');
        const validId = parsedId.data;
        const rpc = connection();
        if (rpc) {
          return rpc.request(message('achievements.unlock', { id: validId }), 'achievements.unlocked');
        }
        report?.(`achievements.unlock (${validId})`);
        const existing = localStore.get(validId);
        if (existing?.unlocked) {
          return { id: validId, unlocked: true, newlyUnlocked: false, xpAwarded: 0, achievement: { ...existing } };
        }
        const xp = existing?.xp ?? 50;
        const item: AchievementItem = existing
          ? {
            ...existing,
            unlocked: true,
            unlockedAt: new Date().toISOString(),
            progress: Math.max(existing.progress, existing.target ?? 1),
          }
          : {
            id: validId,
            name: { en: validId, vi: validId },
            description: null,
            xp,
            progress: 1,
            target: 1,
            unlocked: true,
            unlockedAt: new Date().toISOString(),
          };
        localStore.set(validId, item);
        return { id: validId, unlocked: true, newlyUnlocked: true, xpAwarded: xp, achievement: { ...item } };
      },

      async progress(id: string, value: number): Promise<AchievementProgressResult> {
        assertEnabled();
        const parsedId = achievementId.safeParse(id);
        if (!parsedId.success) throw new Error('Invalid achievement ID');
        const parsedValue = achievementProgressValue.safeParse(value);
        if (!parsedValue.success) throw new Error('Invalid achievement progress value');
        const validId = parsedId.data;
        const validValue = parsedValue.data;
        const rpc = connection();
        if (rpc) {
          return rpc.request(message('achievements.progress', { id: validId, value: validValue }), 'achievements.progressed');
        }
        report?.(`achievements.progress (${validId}=${validValue})`);
        const existing = localStore.get(validId);
        const nextProgress = Math.max(existing?.progress ?? 0, validValue);
        const target = existing?.target ?? null;
        const shouldUnlock = !existing?.unlocked && target !== null && nextProgress >= target;
        const xpAwarded = shouldUnlock ? (existing?.xp ?? 50) : 0;
        const item: AchievementItem = existing
          ? {
            ...existing,
            progress: nextProgress,
            ...(shouldUnlock ? { unlocked: true, unlockedAt: new Date().toISOString() } : {}),
          }
          : {
            id: validId,
            name: { en: validId, vi: validId },
            description: null,
            xp: 50,
            progress: nextProgress,
            target: null,
            unlocked: false,
            unlockedAt: null,
          };
        localStore.set(validId, item);
        return {
          id: validId,
          progress: item.progress,
          unlocked: item.unlocked,
          newlyUnlocked: shouldUnlock,
          xpAwarded,
          achievement: { ...item },
        };
      },

      async list(): Promise<AchievementItem[]> {
        assertEnabled();
        const rpc = connection();
        if (rpc) {
          return (await rpc.request(message('achievements.list', {}), 'achievements.listed')).achievements;
        }
        report?.('achievements.list');
        return Array.from(localStore.values(), (item) => ({ ...item }));
      },
    },
  };
}
