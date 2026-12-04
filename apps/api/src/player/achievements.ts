import type { connectDatabase } from '@gp/db';
import { users } from '@gp/db/auth';
import type { LocalizedText } from '@gp/db/catalog';
import { achievementsDef, achievementsUser } from '@gp/db/player';
import { studioGameDefinitions } from '@gp/db/studio';
import { and, asc, eq } from 'drizzle-orm';
import { applyAchievementXp, xpForNextLevel } from './xp.js';

type Db = ReturnType<typeof connectDatabase>['db'];
type DbExecutor = Pick<Db, 'select' | 'insert' | 'update'>;

export interface PlayerAchievementItem {
  id: string;
  name: LocalizedText;
  description: LocalizedText | null;
  xp: number;
  progress: number;
  target: number | null;
  unlocked: boolean;
  unlockedAt: string | null;
}

export class AchievementError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function formatItem(
  def: typeof achievementsDef.$inferSelect,
  row: typeof achievementsUser.$inferSelect | undefined,
): PlayerAchievementItem {
  return {
    id: def.id,
    name: def.name,
    description: def.description ?? null,
    xp: def.xp,
    progress: row?.progress ?? 0,
    target: def.target ?? null,
    unlocked: row?.unlocked ?? false,
    unlockedAt: row?.unlockedAt ? row.unlockedAt.toISOString() : null,
  };
}

export async function syncGameAchievements(db: DbExecutor, gameId: string) {
  const [studioDef] = await db
    .select({ achievements: studioGameDefinitions.achievements })
    .from(studioGameDefinitions)
    .where(eq(studioGameDefinitions.gameId, gameId))
    .limit(1);

  if (studioDef?.achievements.length) {
    const now = new Date();
    for (let position = 0; position < studioDef.achievements.length; position++) {
      const item = studioDef.achievements[position];
      if (!Number.isInteger(item.xp) || item.xp < 10 || item.xp > 500) continue;
      await db
        .insert(achievementsDef)
        .values({
          gameId,
          id: item.id,
          name: item.name,
          xp: item.xp,
          position,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [achievementsDef.gameId, achievementsDef.id],
          set: {
            name: item.name,
            xp: item.xp,
            position,
            updatedAt: now,
          },
        });
    }
  }

  return db
    .select()
    .from(achievementsDef)
    .where(eq(achievementsDef.gameId, gameId))
    .orderBy(asc(achievementsDef.position), asc(achievementsDef.id));
}

export async function listGameAchievements(db: Db, gameId: string, userId: string | null): Promise<PlayerAchievementItem[]> {
  const defs = await syncGameAchievements(db, gameId);
  if (!defs.length) return [];
  if (!userId) return defs.map((def) => formatItem(def, undefined));

  const rows = await db
    .select()
    .from(achievementsUser)
    .where(and(eq(achievementsUser.userId, userId), eq(achievementsUser.gameId, gameId)));
  const byId = new Map(rows.map((row) => [row.achievementId, row]));
  return defs.map((def) => formatItem(def, byId.get(def.id)));
}

export async function unlockGameAchievement(
  db: Db,
  { userId, gameId, achievementId }: { userId: string; gameId: string; achievementId: string },
) {
  await syncGameAchievements(db, gameId);

  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, level: users.level, xp: users.xp })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (!user) throw new AchievementError(404, 'User not found');

    const [def] = await tx
      .select()
      .from(achievementsDef)
      .where(and(eq(achievementsDef.gameId, gameId), eq(achievementsDef.id, achievementId)))
      .limit(1);
    if (!def) throw new AchievementError(404, 'Achievement not found');
    if (def.xp < 10 || def.xp > 500) throw new AchievementError(422, 'Achievement XP out of range');

    const [existing] = await tx
      .select()
      .from(achievementsUser)
      .where(
        and(
          eq(achievementsUser.userId, userId),
          eq(achievementsUser.gameId, gameId),
          eq(achievementsUser.achievementId, achievementId),
        ),
      )
      .for('update');

    if (existing?.unlocked) {
      return {
        id: def.id,
        unlocked: true,
        newlyUnlocked: false,
        xpAwarded: 0,
        level: user.level,
        xp: user.xp,
        nextLevelXp: xpForNextLevel(user.level),
        achievement: formatItem(def, existing),
      };
    }

    const now = new Date();
    const nextProgress = Math.max(existing?.progress ?? 0, def.target ?? 1);
    const leveled = applyAchievementXp(user.level, user.xp, def.xp);

    await tx
      .update(users)
      .set({ level: leveled.level, xp: leveled.xp, updatedAt: now })
      .where(eq(users.id, userId));

    const [saved] = await tx
      .insert(achievementsUser)
      .values({
        userId,
        gameId,
        achievementId,
        progress: nextProgress,
        unlocked: true,
        unlockedAt: now,
        xpAwarded: def.xp,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [achievementsUser.userId, achievementsUser.gameId, achievementsUser.achievementId],
        set: {
          progress: nextProgress,
          unlocked: true,
          unlockedAt: now,
          xpAwarded: def.xp,
          updatedAt: now,
        },
      })
      .returning();

    return {
      id: def.id,
      unlocked: true,
      newlyUnlocked: true,
      xpAwarded: def.xp,
      ...leveled,
      achievement: formatItem(def, saved),
    };
  });
}

export async function progressGameAchievement(
  db: Db,
  { userId, gameId, achievementId, value }: { userId: string; gameId: string; achievementId: string; value: number },
) {
  await syncGameAchievements(db, gameId);

  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, level: users.level, xp: users.xp })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (!user) throw new AchievementError(404, 'User not found');

    const [def] = await tx
      .select()
      .from(achievementsDef)
      .where(and(eq(achievementsDef.gameId, gameId), eq(achievementsDef.id, achievementId)))
      .limit(1);
    if (!def) throw new AchievementError(404, 'Achievement not found');
    if (def.xp < 10 || def.xp > 500) throw new AchievementError(422, 'Achievement XP out of range');

    const [existing] = await tx
      .select()
      .from(achievementsUser)
      .where(
        and(
          eq(achievementsUser.userId, userId),
          eq(achievementsUser.gameId, gameId),
          eq(achievementsUser.achievementId, achievementId),
        ),
      )
      .for('update');

    const now = new Date();
    const nextProgress = Math.max(existing?.progress ?? 0, value);
    const shouldUnlock = !existing?.unlocked && def.target !== null && nextProgress >= def.target;

    if (shouldUnlock) {
      const leveled = applyAchievementXp(user.level, user.xp, def.xp);
      await tx
        .update(users)
        .set({ level: leveled.level, xp: leveled.xp, updatedAt: now })
        .where(eq(users.id, userId));

      const [saved] = await tx
        .insert(achievementsUser)
        .values({
          userId,
          gameId,
          achievementId,
          progress: nextProgress,
          unlocked: true,
          unlockedAt: now,
          xpAwarded: def.xp,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [achievementsUser.userId, achievementsUser.gameId, achievementsUser.achievementId],
          set: {
            progress: nextProgress,
            unlocked: true,
            unlockedAt: now,
            xpAwarded: def.xp,
            updatedAt: now,
          },
        })
        .returning();

      return {
        id: def.id,
        progress: saved.progress,
        unlocked: true,
        newlyUnlocked: true,
        xpAwarded: def.xp,
        ...leveled,
        achievement: formatItem(def, saved),
      };
    }

    const [saved] = await tx
      .insert(achievementsUser)
      .values({
        userId,
        gameId,
        achievementId,
        progress: nextProgress,
        unlocked: existing?.unlocked ?? false,
        unlockedAt: existing?.unlockedAt ?? null,
        xpAwarded: existing?.xpAwarded ?? 0,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [achievementsUser.userId, achievementsUser.gameId, achievementsUser.achievementId],
        set: {
          progress: nextProgress,
          updatedAt: now,
        },
      })
      .returning();

    return {
      id: def.id,
      progress: saved.progress,
      unlocked: saved.unlocked,
      newlyUnlocked: false,
      xpAwarded: 0,
      level: user.level,
      xp: user.xp,
      nextLevelXp: xpForNextLevel(user.level),
      achievement: formatItem(def, saved),
    };
  });
}
