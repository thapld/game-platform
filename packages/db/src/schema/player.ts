import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { games, type LocalizedText } from './catalog.js';

const time = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const favorites = pgTable('favorites', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  createdAt: time('created_at'),
}, (table) => [
  primaryKey({ columns: [table.userId, table.gameId] }),
  index('favorites_user_created_idx').on(table.userId, table.createdAt),
]);

export const likes = pgTable('likes', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  createdAt: time('created_at'),
}, (table) => [
  primaryKey({ columns: [table.userId, table.gameId] }),
  index('likes_game_idx').on(table.gameId),
]);

export const ratings = pgTable('ratings', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  score: integer().notNull(),
  createdAt: time('created_at'),
  updatedAt: time('updated_at'),
}, (table) => [
  primaryKey({ columns: [table.userId, table.gameId] }),
  index('ratings_game_idx').on(table.gameId),
  check('ratings_score_range', sql`${table.score} >= 1 and ${table.score} <= 5`),
]);

export const playSessions = pgTable('play_sessions', {
  id: text().primaryKey(),
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  startedAt: time('started_at'),
  lastHeartbeatAt: time('last_heartbeat_at'),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  durationSeconds: integer('duration_seconds').notNull().default(0),
}, (table) => [
  index('play_sessions_user_started_idx').on(table.userId, table.startedAt),
  index('play_sessions_game_idx').on(table.gameId),
  check('play_sessions_duration_nonneg', sql`${table.durationSeconds} >= 0`),
]);

export const achievementsDef = pgTable('achievements_def', {
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  id: text().notNull(),
  name: jsonb().$type<LocalizedText>().notNull(),
  description: jsonb().$type<LocalizedText>(),
  xp: integer().notNull(),
  target: integer(),
  icon: text(),
  position: integer().notNull().default(0),
  createdAt: time('created_at'),
  updatedAt: time('updated_at'),
}, (table) => [
  primaryKey({ columns: [table.gameId, table.id] }),
  check('achievements_def_xp_range', sql`${table.xp} >= 10 and ${table.xp} <= 500`),
  check('achievements_def_target_pos', sql`${table.target} is null or ${table.target} >= 1`),
]);

export const achievementsUser = pgTable('achievements_user', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  achievementId: text('achievement_id').notNull(),
  progress: integer().notNull().default(0),
  unlocked: boolean().notNull().default(false),
  unlockedAt: timestamp('unlocked_at', { withTimezone: true }),
  xpAwarded: integer('xp_awarded').notNull().default(0),
  updatedAt: time('updated_at'),
}, (table) => [
  primaryKey({ columns: [table.userId, table.gameId, table.achievementId] }),
  foreignKey({
    columns: [table.gameId, table.achievementId],
    foreignColumns: [achievementsDef.gameId, achievementsDef.id],
  }).onDelete('cascade'),
  index('achievements_user_unlocked_idx').on(table.userId, table.unlocked, table.unlockedAt),
  check('achievements_user_progress_nonneg', sql`${table.progress} >= 0`),
  check('achievements_user_xp_nonneg', sql`${table.xpAwarded} >= 0`),
]);
