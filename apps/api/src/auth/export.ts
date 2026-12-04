import { and, eq, isNull } from 'drizzle-orm';
import { accounts, sessions, userConsents, users } from '@gp/db/auth';
import { gameReports } from '@gp/db/catalog';
import { events } from '@gp/db/events';
import { cloudData, scores } from '@gp/db/leaderboard';
import { achievementsUser, favorites, likes, playSessions, ratings } from '@gp/db/player';
import { studioAgreements, studioMembers } from '@gp/db/studio';
import type { FastifyInstance } from 'fastify';

export async function exportAccount(db: FastifyInstance['db'], id: string) {
  return db.transaction(async (tx) => {
    const [profile] = await tx.select().from(users).where(and(eq(users.id, id), isNull(users.deletedAt)));
    if (!profile) return null;
    const [
      signInMethods, sessionHistory, consents, savedData, leaderboardScores, achievements,
      favoriteGames, likedGames, gameRatings, gamesPlayed, gameEvents, studios, agreements, reports,
    ] = await Promise.all([
      tx.select({ provider: accounts.providerId, createdAt: accounts.createdAt }).from(accounts).where(eq(accounts.userId, id)),
      tx.select({
        createdAt: sessions.createdAt, expiresAt: sessions.expiresAt,
        ipAddress: sessions.ipAddress, userAgent: sessions.userAgent,
      }).from(sessions).where(eq(sessions.userId, id)),
      tx.select().from(userConsents).where(eq(userConsents.userId, id)),
      tx.select().from(cloudData).where(eq(cloudData.userId, id)),
      tx.select().from(scores).where(eq(scores.userId, id)),
      tx.select().from(achievementsUser).where(eq(achievementsUser.userId, id)),
      tx.select().from(favorites).where(eq(favorites.userId, id)),
      tx.select().from(likes).where(eq(likes.userId, id)),
      tx.select().from(ratings).where(eq(ratings.userId, id)),
      tx.select().from(playSessions).where(eq(playSessions.userId, id)),
      tx.select().from(events).where(eq(events.userId, id)),
      tx.select().from(studioMembers).where(eq(studioMembers.userId, id)),
      tx.select().from(studioAgreements).where(eq(studioAgreements.acceptedBy, id)),
      tx.select().from(gameReports).where(eq(gameReports.userId, id)),
    ]);
    return {
      profile, signInMethods, sessionHistory, consents, savedData, leaderboardScores, achievements,
      favoriteGames, likedGames, gameRatings, gamesPlayed, gameEvents, studios, agreements, reports,
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}
