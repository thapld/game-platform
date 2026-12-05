import { users } from './auth.js';
import { sql } from 'drizzle-orm';
import { boolean, customType, index, integer, jsonb, pgEnum, pgTable, real, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export type LocalizedText = { en: string; vi: string };
export type GameControl = { keys: string; label: LocalizedText; mobile?: boolean };

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
export const catalogStatus = pgEnum('catalog_status', ['draft', 'published', 'archived']);
export const gameDisplayMode = pgEnum('game_display_mode', ['landscape', 'portrait', 'adaptive']);
export type GameDisplayMode = (typeof gameDisplayMode.enumValues)[number];
export type GamePlaybackSettings = {
  displayMode: GameDisplayMode;
  prerollEnabled: boolean;
  rewardedEnabled: boolean;
};

export const categories = pgTable('categories', {
  id: text().primaryKey(),
  name: jsonb().$type<LocalizedText>().notNull(),
  position: integer().notNull().default(0),
});

export const games = pgTable('games', {
  id: text().primaryKey(),
  slug: text().notNull(),
  title: jsonb().$type<LocalizedText>().notNull(),
  shortTitle: jsonb('short_title').$type<LocalizedText>(),
  description: jsonb().$type<LocalizedText>().notNull(),
  categoryId: text('category_id').notNull().references(() => categories.id),
  tags: jsonb().$type<LocalizedText[]>().notNull().default([]),
  controls: jsonb().$type<GameControl[]>().notNull().default([]),
  coverUrl: text('cover_url').notNull(),
  coverVariants: jsonb('cover_variants').$type<Record<320 | 640 | 1280, string>>(),
  firstPublishedAt: timestamp('first_published_at', { withTimezone: true }),
  trendingScore: integer('trending_score').notNull().default(0),
  status: catalogStatus().notNull().default('draft'),
  liveBuildId: text('live_build_id'),
  studioId: text('studio_id').notNull(),
  studioName: text('studio_name').notNull().default(''),
  displayMode: gameDisplayMode('display_mode').notNull().default('landscape'),
  prerollEnabled: boolean('preroll_enabled').notNull().default(true),
  rewardedEnabled: boolean('rewarded_enabled').notNull().default(true),
  featuredRank: integer('featured_rank'),
  catalogRank: integer('catalog_rank').notNull().default(0),
  playerCount: integer('player_count').notNull().default(0),
  rating: real().notNull().default(0),
  badge: text().$type<'hot' | 'new' | '2p'>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  searchDocument: tsvector('search_document').notNull().default(sql`''::tsvector`),
  searchTitle: text('search_title').notNull().default(''),
}, (table) => [
  uniqueIndex('games_slug_idx').on(table.slug),
  index('games_public_idx').on(table.status, table.categoryId, table.catalogRank),
  index('games_search_document_idx').using('gin', table.searchDocument).where(sql`${table.status} = 'published'`),
  index('games_search_title_idx').using('gin', table.searchTitle.op('gin_trgm_ops')).where(sql`${table.status} = 'published'`),
]);

export const catalogGameColumns = {
  id: games.id, slug: games.slug, title: games.title, shortTitle: games.shortTitle,
  description: games.description, categoryId: games.categoryId, tags: games.tags, controls: games.controls,
  coverUrl: games.coverUrl, coverVariants: games.coverVariants, firstPublishedAt: games.firstPublishedAt,
  trendingScore: games.trendingScore, liveBuildId: games.liveBuildId, studioName: games.studioName,
  featuredRank: games.featuredRank, catalogRank: games.catalogRank, playerCount: games.playerCount,
  rating: games.rating, badge: games.badge, updatedAt: games.updatedAt,
};
type CatalogGameRow = Pick<typeof games.$inferSelect, keyof typeof catalogGameColumns>;
export type CatalogGame = Omit<CatalogGameRow, 'updatedAt' | 'firstPublishedAt'> & { updatedAt: string; firstPublishedAt: string | null };
export type CatalogCategory = typeof categories.$inferSelect;
export type CatalogPage = { games: CatalogGame[]; categories: CatalogCategory[]; total: number };
export type CatalogDetail = { game: CatalogGame; related: CatalogGame[]; category: CatalogCategory };

export const gameReports = pgTable('game_reports', {
  id: text().primaryKey(),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  detail: text().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
}, (table) => [index('game_reports_queue_idx').on(table.resolvedAt, table.createdAt)]);

export const houseAds = pgTable('house_ads', {
  id: text().primaryKey(),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  title: jsonb().$type<LocalizedText>().notNull(),
  imageUrl: text('image_url').notNull(),
  enabled: boolean().notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
