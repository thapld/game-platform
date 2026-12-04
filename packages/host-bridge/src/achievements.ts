import {
  achievementItem,
  achievementProgressResult,
  achievementUnlockResult,
  message,
  type AchievementItem,
  type AchievementProgressResult,
  type AchievementUnlockResult,
  type GameMessage,
  type HostMessage,
} from '@gp/protocol';
import * as z from 'zod/mini';

type AchievementRequest = Extract<GameMessage, { type: 'achievements.unlock' | 'achievements.progress' | 'achievements.list' }>;

export interface BridgeAchievements {
  unlock: (id: string) => Promise<AchievementUnlockResult>;
  progress: (id: string, value: number) => Promise<AchievementProgressResult>;
  list: () => Promise<AchievementItem[]>;
}

export async function respondToAchievements(
  request: AchievementRequest,
  achievements: BridgeAchievements | undefined,
): Promise<HostMessage> {
  switch (request.type) {
    case 'achievements.unlock': {
      const result = await achievements?.unlock(request.payload.id).catch(() => null);
      return message('achievements.unlocked', result ?? {
        id: request.payload.id,
        unlocked: false,
        newlyUnlocked: false,
        xpAwarded: 0,
        achievement: null,
      }, request.id);
    }
    case 'achievements.progress': {
      const result = await achievements?.progress(request.payload.id, request.payload.value).catch(() => null);
      return message('achievements.progressed', result ?? {
        id: request.payload.id,
        progress: 0,
        unlocked: false,
        newlyUnlocked: false,
        xpAwarded: 0,
        achievement: null,
      }, request.id);
    }
    case 'achievements.list': {
      const items = await achievements?.list().catch(() => null);
      return message('achievements.listed', { achievements: items ?? [] }, request.id);
    }
  }
}

const unlockResponse = z.object(achievementUnlockResult.shape);
const progressResponse = z.object(achievementProgressResult.shape);
const listResponse = z.object({ achievements: z.array(achievementItem) });

export function createPortalAchievements(gameId: string): BridgeAchievements {
  return {
    async unlock(id) {
      const response = await fetch('/api/player/achievements/unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameId, achievementId: id }),
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return { id, unlocked: false, newlyUnlocked: false, xpAwarded: 0, achievement: null };
      }
      return unlockResponse.parse(await response.json());
    },
    async progress(id, value) {
      const response = await fetch('/api/player/achievements/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameId, achievementId: id, value }),
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return { id, progress: 0, unlocked: false, newlyUnlocked: false, xpAwarded: 0, achievement: null };
      }
      return progressResponse.parse(await response.json());
    },
    async list() {
      const response = await fetch(`/api/player/achievements?gameId=${encodeURIComponent(gameId)}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) return [];
      return listResponse.parse(await response.json()).achievements;
    },
  };
}
