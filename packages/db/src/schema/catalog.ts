import { sql } from 'drizzle-orm';
import { customType, index, integer, jsonb, pgEnum, pgTable, real, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export type LocalizedText = { en: string; vi: string };
export type GameControl = { keys: string; label: LocalizedText; mobile?: boolean };

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
export const catalogStatus = pgEnum('catalog_status', ['draft', 'published', 'archived']);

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
  status: catalogStatus().notNull().default('draft'),
  liveBuildId: text('live_build_id'),
  studioId: text('studio_id').notNull(),
  studioName: text('studio_name').notNull().default(''),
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
  coverUrl: games.coverUrl, liveBuildId: games.liveBuildId, studioName: games.studioName,
  featuredRank: games.featuredRank, catalogRank: games.catalogRank, playerCount: games.playerCount,
  rating: games.rating, badge: games.badge, updatedAt: games.updatedAt,
};
export type CatalogGame = Omit<typeof games.$inferSelect, 'status' | 'studioId' | 'searchTitle' | 'searchDocument' | 'updatedAt'> & { updatedAt: string };
export type CatalogCategory = typeof categories.$inferSelect;
export type CatalogPage = { games: CatalogGame[]; categories: CatalogCategory[]; total: number };
export type CatalogDetail = { game: CatalogGame; related: CatalogGame[]; category: CatalogCategory };
