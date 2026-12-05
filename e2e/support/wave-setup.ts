import { randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { eq, inArray } from 'drizzle-orm';
import { connectDatabase } from '@gp/db';
import { accounts, users, type UserRole } from '@gp/db/auth';
import { games } from '@gp/db/catalog';
import { achievementsDef, achievementsUser, favorites, playSessions } from '@gp/db/player';
import { builds, studioMembers, studios } from '@gp/db/studio';
import { fixtureGames } from '../../apps/api/src/catalog/fixtures.js';
import { catalogEnv } from '../game-edge-env.js';

export default async function setupWave() {
  const run = randomUUID().slice(0, 8);
  const { db, close } = connectDatabase(catalogEnv.DATABASE_URL);
  const makeUser = (kind: string, role: UserRole, name: string, extra?: { username?: string; level?: number; xp?: number }) => ({
    id: randomUUID(), email: `wave-${kind}-${run}@example.test`,
    password: randomUUID(), username: extra?.username ?? `wave-${kind}-${run}`, role, name,
    level: extra?.level ?? 1, xp: extra?.xp ?? 0,
  });
  const visualStudio = makeUser('studio', 'studio', 'Studio Kinetic');
  const admin = makeUser('admin', 'admin', 'Catalog Admin');
  const reviewer = makeUser('qa', 'qa', 'Lan Anh');
  const author = makeUser('author', 'player', 'Wave A developer');
  const profilePlayer = makeUser('profile', 'player', 'Minh Khoa', { username: `minhkhoa_${run}`, level: 14, xp: 2480 });
  const people = [visualStudio, reviewer, author, profilePlayer, admin];
  const studioId = randomUUID();
  const releaseSlug = `wave-a-target-${run}`;
  const studioName = `Wave A Studio ${run}`;
  const visualRows = [
    ['Neon Drift 2099', '2.1.0', 'approved', '11c2bd126a3c', 'racing', 1_120_400, 13_400_000],
    ['Moto X3M Canyon', '2.4.0', 'in_review', '866e282b9b46', 'racing', 418_200, 14_200_000],
    ['Dungeon Dash Quest', '1.0.3', 'in_review', 'f7dcee9955ed', 'adventure', 304_310, 18_600_000],
    ['Sunny Valley Farm', '1.2.0', 'in_review', '48e4af0a92ed', 'adventure', 0, 9_800_000],
  ] as const;
  const visualGames = visualRows.map(([title, , , cover, categoryId, playerCount], index) => ({
    id: randomUUID(), slug: `wave-visual-${run}-${index}`, studioId, studioName: 'Studio Kinetic',
    title: { en: title, vi: title }, description: { en: title, vi: title }, categoryId,
    playerCount, coverUrl: `/catalog-art/${cover}.jpg`,
  }));

  try {
    const credentials = await Promise.all(people.map(async (person) => ({
      id: randomUUID(), userId: person.id, accountId: person.id, providerId: 'credential',
      password: await hashPassword(person.password),
    })));
    await db.transaction(async (tx) => {
      for (const { id, featuredRank, badge } of fixtureGames) {
        await tx.update(games).set({ featuredRank: featuredRank ?? null, badge: badge ?? null, trendingScore: 0 })
          .where(eq(games.id, id));
      }
      await tx.insert(users).values(people.map((person) => ({
        id: person.id, email: person.email, username: person.username, role: person.role, name: person.name,
        emailVerified: true, level: person.level, xp: person.xp,
      })));
      await tx.insert(accounts).values(credentials);
      await tx.insert(studios).values({ id: studioId, name: 'Studio Kinetic', refCode: `visual-${run}`, status: 'approved' });
      await tx.insert(studioMembers).values({ studioId, userId: visualStudio.id });
      await tx.insert(games).values(visualGames);
      await tx.insert(builds).values(visualRows.map(([, version, status, , , , size], index) => ({
        id: randomUUID(), gameId: visualGames[index].id, version, status, size,
        checks: [
          { id: 'size', passed: true, detail: `${(size / 1_000_000).toFixed(1)} MB` },
          { id: 'archive', passed: true },
          { id: 'index', passed: true },
          { id: 'sdk', passed: true, detail: 'GPSDK' },
          { id: 'links', passed: true },
          { id: 'ads', passed: true },
        ],
      })));
      const [sampleGame] = await tx.select({ id: games.id }).from(games).where(eq(games.id, 'sample')).limit(1);
      if (sampleGame) {
        const defs = [
          { id: `visual-ach-1-${run}`, name: { en: 'Drift Master', vi: 'Bậc thầy Drift' }, description: { en: 'Complete 10 laps in Neon Drift 2099.', vi: 'Hoàn thành 10 vòng đua liên tiếp trong Neon Drift 2099.' }, xp: 250, icon: 'speed', target: null, position: 0 },
          { id: `visual-ach-2-${run}`, name: { en: 'Kart Champion', vi: 'Nhà vô địch Kart' }, description: { en: 'Win 5 matches in Smash Karts Arena.', vi: 'Đạt hạng nhất 5 trận đấu trường Smash Karts Arena.' }, xp: 300, icon: 'military_tech', target: null, position: 1 },
          { id: `visual-ach-3-${run}`, name: { en: 'Block Record', vi: 'Kỷ lục gia xếp khối' }, description: { en: 'Reach a 20 combo in Prism Block Blast.', vi: 'Đạt chuỗi 20 combo trong Prism Block Blast.' }, xp: 400, icon: 'extension', target: 20, position: 2 },
          { id: `visual-ach-4-${run}`, name: { en: 'Ace Pilot', vi: 'Phi công Át chủ bài' }, description: { en: 'Clear stage 10 in Sky Striker Ace.', vi: 'Vượt qua ải 10 không mất mạng trong Sky Striker Ace.' }, xp: 200, icon: 'trophy', target: null, position: 3 },
          { id: `visual-ach-5-${run}`, name: { en: 'Team Player', vi: 'Đồng đội ăn ý' }, description: { en: 'Play 10 two-player matches.', vi: 'Chơi 10 trận chế độ 2 Người chơi cùng bạn bè.' }, xp: 150, icon: 'award', target: 10, position: 4 },
          { id: `visual-ach-6-${run}`, name: { en: '7-Day Streak', vi: 'Chuỗi 7 ngày' }, description: { en: 'Play at least 1 match every day for 7 days.', vi: 'Đăng nhập và chơi ít nhất 1 ván mỗi ngày trong 1 tuần.' }, xp: 350, icon: 'local_fire_department', target: null, position: 5 },
        ];
        await tx.insert(achievementsDef).values(defs.map((d) => ({ gameId: sampleGame.id, ...d }))).onConflictDoNothing();
        await tx.insert(achievementsUser).values([
          { userId: profilePlayer.id, gameId: sampleGame.id, achievementId: defs[0].id, progress: 1, unlocked: true, xpAwarded: 250, unlockedAt: new Date() },
          { userId: profilePlayer.id, gameId: sampleGame.id, achievementId: defs[1].id, progress: 1, unlocked: true, xpAwarded: 300, unlockedAt: new Date() },
          { userId: profilePlayer.id, gameId: sampleGame.id, achievementId: defs[2].id, progress: 15, unlocked: false, xpAwarded: 0 },
          { userId: profilePlayer.id, gameId: sampleGame.id, achievementId: defs[3].id, progress: 1, unlocked: true, xpAwarded: 200, unlockedAt: new Date() },
          { userId: profilePlayer.id, gameId: sampleGame.id, achievementId: defs[4].id, progress: 6, unlocked: false, xpAwarded: 0 },
          { userId: profilePlayer.id, gameId: sampleGame.id, achievementId: defs[5].id, progress: 1, unlocked: true, xpAwarded: 350, unlockedAt: new Date() },
        ]);
        await tx.insert(favorites).values({ userId: profilePlayer.id, gameId: sampleGame.id }).onConflictDoNothing();
        await tx.insert(playSessions).values({ id: randomUUID(), userId: profilePlayer.id, gameId: sampleGame.id, durationSeconds: 1800 });
      }
    });
  } finally {
    await close();
  }

  process.env.GP_WAVE_FIXTURES = JSON.stringify({
    studio: { email: visualStudio.email, password: visualStudio.password },
    qa: { email: reviewer.email, password: reviewer.password },
    admin: { email: admin.email, password: admin.password },
    author: { email: author.email, password: author.password },
    profile: { email: profilePlayer.email, password: profilePlayer.password },
    releaseSlug, studioName,
    visualGameId: visualGames[0].id,
    visualUploadGameId: visualGames[1].id,
  });

  return async () => {
    const { db, close } = connectDatabase(catalogEnv.DATABASE_URL);
    try {
      await db.transaction(async (tx) => {
        const owners = await tx.select({ studioId: studioMembers.studioId }).from(studioMembers)
          .where(eq(studioMembers.userId, author.id));
        await tx.delete(achievementsDef).where(inArray(achievementsDef.id, [
          `visual-ach-1-${run}`, `visual-ach-2-${run}`, `visual-ach-3-${run}`,
          `visual-ach-4-${run}`, `visual-ach-5-${run}`, `visual-ach-6-${run}`,
        ]));
        await tx.delete(games).where(inArray(games.studioId, [studioId, ...owners.map((record) => record.studioId)]));
        await tx.delete(studios).where(inArray(studios.id, [studioId, ...owners.map((record) => record.studioId)]));
        await tx.delete(users).where(inArray(users.id, people.map((person) => person.id)));
      });
    } finally {
      await close();
    }
  };
}
