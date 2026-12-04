import { index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { games, type LocalizedText } from './catalog.js';

const timestampNow = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();
export const studioStatus = pgEnum('studio_status', ['pending', 'approved', 'rejected']);
export const buildStatus = pgEnum('build_status', ['pending_upload', 'uploaded', 'checking', 'ready_for_review', 'in_review', 'changes_requested', 'approved', 'rejected']);

export type BuildCheck = { id: string; passed: boolean; detail?: string };
export type RuntimeCheck = 'init' | 'loadingStop' | 'gameplayStart';
export type StudioAchievement = { id: string; name: LocalizedText; xp: number };
export type StudioLeaderboard = { id: string; name: LocalizedText; min: number; max: number; sort: 'asc' | 'desc' };

export const studios = pgTable('studios', {
  id: text().primaryKey(),
  name: text().notNull(),
  refCode: text('ref_code').notNull().unique(),
  status: studioStatus().notNull().default('pending'),
  createdAt: timestampNow('created_at'),
});

export const studioMembers = pgTable('studio_members', {
  studioId: text('studio_id').notNull().references(() => studios.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
}, (table) => [primaryKey({ columns: [table.studioId, table.userId] }), index('studio_members_user_idx').on(table.userId)]);

export const studioAgreements = pgTable('studio_agreements', {
  studioId: text('studio_id').notNull().references(() => studios.id, { onDelete: 'cascade' }),
  version: text().notNull(),
  acceptedBy: text('accepted_by').references(() => users.id, { onDelete: 'set null' }),
  acceptedAt: timestampNow('accepted_at'),
}, (table) => [primaryKey({ columns: [table.studioId, table.version] })]);

export const builds = pgTable('builds', {
  id: text().primaryKey(),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  version: text().notNull(),
  size: integer().notNull(),
  status: buildStatus().notNull().default('pending_upload'),
  checks: jsonb().$type<BuildCheck[]>().notNull().default([]),
  runtimeChecks: jsonb('runtime_checks').$type<RuntimeCheck[]>().notNull().default([]),
  studioTestedAt: timestamp('studio_tested_at', { withTimezone: true }),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  reviewNotes: text('review_notes'),
  createdAt: timestampNow('created_at'),
  updatedAt: timestampNow('updated_at'),
}, (table) => [index('builds_queue_idx').on(table.status, table.createdAt), uniqueIndex('builds_version_idx').on(table.gameId, table.version)]);

export const gameBackendDomains = pgTable('game_backend_domains', {
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  origin: text().notNull(),
}, (table) => [primaryKey({ columns: [table.gameId, table.origin] })]);

export const studioGameDefinitions = pgTable('studio_game_definitions', {
  gameId: text('game_id').primaryKey().references(() => games.id, { onDelete: 'cascade' }),
  achievements: jsonb().$type<StudioAchievement[]>().notNull().default([]),
  leaderboards: jsonb().$type<StudioLeaderboard[]>().notNull().default([]),
});
