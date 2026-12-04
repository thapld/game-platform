import {
  doublePrecision, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { games, type LocalizedText } from './catalog.js';

const timestampNow = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();
export const leaderboardSort = pgEnum('leaderboard_sort', ['asc', 'desc']);
export type LeaderboardSort = (typeof leaderboardSort.enumValues)[number];

export const leaderboardsDef = pgTable('leaderboards_def', {
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  id: text().notNull(),
  name: jsonb().$type<LocalizedText>().notNull().default({ en: '', vi: '' }),
  min: doublePrecision().notNull(),
  max: doublePrecision().notNull(),
  sort: leaderboardSort().notNull().default('desc'),
  createdAt: timestampNow('created_at'),
  updatedAt: timestampNow('updated_at'),
}, (table) => [primaryKey({ columns: [table.gameId, table.id] })]);

export const scores = pgTable('scores', {
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  boardId: text('board_id').notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  score: doublePrecision().notNull(),
  createdAt: timestampNow('created_at'),
  updatedAt: timestampNow('updated_at'),
}, (table) => [
  primaryKey({ columns: [table.gameId, table.boardId, table.userId] }),
  foreignKey({
    columns: [table.gameId, table.boardId],
    foreignColumns: [leaderboardsDef.gameId, leaderboardsDef.id],
  }).onDelete('cascade'),
  index('scores_board_score_idx').on(table.gameId, table.boardId, table.score),
]);

export const cloudData = pgTable('cloud_data', {
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  key: text().notNull(),
  value: jsonb().$type<unknown>().notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  updatedAt: timestampNow('updated_at'),
}, (table) => [
  primaryKey({ columns: [table.userId, table.gameId, table.key] }),
  index('cloud_data_user_game_idx').on(table.userId, table.gameId),
]);
