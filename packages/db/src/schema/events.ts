import { sql, type SQL } from 'drizzle-orm';
import {
  date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { games } from './catalog.js';
import { studios } from './studio.js';

export const analyticsEventTypes = [
  'loadingStart',
  'loadingStop',
  'gameplayStart',
  'gameplayStop',
  'adImpression',
  'happytime',
  'heartbeat',
  'error',
  'launch',
] as const;

export type AnalyticsEventType = (typeof analyticsEventTypes)[number];

export const trafficSource = pgEnum('traffic_source', ['portal', 'studio']);
export type TrafficSource = (typeof trafficSource.enumValues)[number];

export const revenueImportStatus = pgEnum('revenue_import_status', ['pending', 'processing', 'completed', 'failed']);
export type RevenueImportStatus = (typeof revenueImportStatus.enumValues)[number];

export type RevenueCsvRow = {
  date: string;
  gameId?: string;
  grossRevenueCents: number;
};

const timestampNow = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' }).notNull().defaultNow();

/**
 * Daily range-partitioned analytics event log (`PARTITION BY RANGE (event_date)` in SQL migration).
 */
export const events = pgTable('events', {
  id: text().notNull(),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  sessionId: text('session_id'),
  eventType: text('event_type').$type<AnalyticsEventType>().notNull(),
  trafficSource: trafficSource('traffic_source').notNull().default('portal'),
  refCode: text('ref_code'),
  metadata: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  occurredAt: timestampNow('occurred_at'),
  eventDate: date('event_date', { mode: 'string' }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.id, table.eventDate] }),
  index('events_game_date_idx').on(table.gameId, table.eventDate, table.eventType),
  index('events_occurred_idx').on(table.occurredAt),
]);

export const dailyGameStats = pgTable('daily_game_stats', {
  statDate: date('stat_date', { mode: 'string' }).notNull(),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  plays: integer().notNull().default(0),
  playsPortal: integer('plays_portal').notNull().default(0),
  playsStudio: integer('plays_studio').notNull().default(0),
  uniquePlayers: integer('unique_players').notNull().default(0),
  loadsStarted: integer('loads_started').notNull().default(0),
  loadsSucceeded: integer('loads_succeeded').notNull().default(0),
  gameplayStops: integer('gameplay_stops').notNull().default(0),
  happytimeCount: integer('happytime_count').notNull().default(0),
  adImpressionsPortal: integer('ad_impressions_portal').notNull().default(0),
  adImpressionsStudio: integer('ad_impressions_studio').notNull().default(0),
  updatedAt: timestampNow('updated_at'),
}, (table) => [
  primaryKey({ columns: [table.statDate, table.gameId] }),
  index('daily_game_stats_game_date_idx').on(table.gameId, table.statDate),
]);

export const revenueImports = pgTable('revenue_imports', {
  id: text().primaryKey(),
  uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  filename: text().notNull(),
  csvContent: text('csv_content').notNull(),
  rows: jsonb().$type<RevenueCsvRow[]>().notNull().default([]),
  status: revenueImportStatus().notNull().default('pending'),
  rowCount: integer('row_count').notNull().default(0),
  totalGrossCents: integer('total_gross_cents').notNull().default(0),
  errorMessage: text('error_message'),
  createdAt: timestampNow('created_at'),
  processedAt: timestamp('processed_at', { withTimezone: true, mode: 'date' }),
});

export const revenueAllocations = pgTable('revenue_allocations', {
  id: text().primaryKey(),
  importId: text('import_id').notNull().references(() => revenueImports.id, { onDelete: 'cascade' }),
  statDate: date('stat_date', { mode: 'string' }).notNull(),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  studioId: text('studio_id').notNull().references(() => studios.id, { onDelete: 'cascade' }),
  trafficSource: trafficSource('traffic_source').notNull(),
  impressions: integer().notNull().default(0),
  grossCents: integer('gross_cents').notNull().default(0),
  shareBps: integer('share_bps').notNull(),
  studioNetCents: integer('studio_net_cents').notNull().default(0),
  portalNetCents: integer('portal_net_cents').notNull().default(0),
  createdAt: timestampNow('created_at'),
}, (table) => [
  uniqueIndex('revenue_allocations_day_game_source_idx').on(table.statDate, table.gameId, table.trafficSource),
  index('revenue_allocations_import_idx').on(table.importId),
  index('revenue_allocations_studio_date_idx').on(table.studioId, table.statDate),
  index('revenue_allocations_game_date_idx').on(table.gameId, table.statDate),
]);

const UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GAME_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export function isValidUtcDate(value: string): boolean {
  if (!UTC_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function toUtcDateString(value: Date | string): string {
  if (typeof value === 'string') {
    if (!isValidUtcDate(value)) throw new Error(`Invalid UTC date: ${value}`);
    return value;
  }
  if (Number.isNaN(value.getTime())) throw new Error('Invalid Date');
  return value.toISOString().slice(0, 10);
}

export class RevenueCsvError extends Error {}

function splitCsvLine(line: string): string[] {
  return line.split(',').map((cell) => {
    const trimmed = cell.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).trim();
    }
    return trimmed;
  });
}

/**
 * Parses daily revenue CSV in either `date,gross_revenue_cents` or `date,game_id,gross_revenue_cents` format.
 */
export function parseRevenueCsv(csv: string): RevenueCsvRow[] {
  const normalized = csv.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) throw new RevenueCsvError('CSV must include a header row and at least one data row');
  if (lines.length > 10_001) throw new RevenueCsvError('CSV exceeds maximum of 10,000 rows');

  const header = splitCsvLine(lines[0]).map((col) => col.toLowerCase());
  const isTwoCol = header.length === 2 && header[0] === 'date' && header[1] === 'gross_revenue_cents';
  const isThreeCol = header.length === 3 && header[0] === 'date' && header[1] === 'game_id' && header[2] === 'gross_revenue_cents';
  if (!isTwoCol && !isThreeCol) {
    throw new RevenueCsvError('CSV header must be "date,gross_revenue_cents" or "date,game_id,gross_revenue_cents"');
  }

  const rows: RevenueCsvRow[] = [];
  const seenKeys = new Set<string>();

  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]);
    if (cells.length !== header.length) {
      throw new RevenueCsvError(`Row ${i + 1}: expected ${header.length} columns`);
    }
    const date = cells[0];
    if (!isValidUtcDate(date)) {
      throw new RevenueCsvError(`Row ${i + 1}: invalid date "${date}" (expected YYYY-MM-DD)`);
    }

    const gameId = isThreeCol ? cells[1] : undefined;
    if (isThreeCol && (!gameId || !GAME_ID_RE.test(gameId))) {
      throw new RevenueCsvError(`Row ${i + 1}: invalid game_id "${gameId ?? ''}"`);
    }

    const rawCents = isThreeCol ? cells[2] : cells[1];
    if (!/^\d+$/.test(rawCents)) {
      throw new RevenueCsvError(`Row ${i + 1}: gross_revenue_cents must be a non-negative integer`);
    }
    const grossRevenueCents = Number(rawCents);
    if (!Number.isSafeInteger(grossRevenueCents)) {
      throw new RevenueCsvError(`Row ${i + 1}: gross_revenue_cents out of safe integer range`);
    }

    const dedupeKey = `${date}:${gameId ?? ''}`;
    if (seenKeys.has(dedupeKey)) {
      throw new RevenueCsvError(`Row ${i + 1}: duplicate entry for ${date}${gameId ? ` and game ${gameId}` : ''}`);
    }
    seenKeys.add(dedupeKey);
    rows.push(gameId ? { date, gameId, grossRevenueCents } : { date, grossRevenueCents });
  }

  return rows;
}

type SqlExecutor = { execute: (query: SQL) => Promise<unknown> };

/**
 * Ensures a daily child partition exists for `events` on the given UTC date (YYYY-MM-DD).
 *
 * `CREATE TABLE ... PARTITION OF events` locks `events` and then the tables its foreign keys
 * reference (`users`, `games`). Deleting a user or game locks those tables first and then
 * cascades into `events`, so creating a partition while a delete runs can deadlock (40P01).
 * When the partition is missing, the referenced tables are therefore locked first, in the
 * same order a delete takes them, inside one transaction with the partition creation.
 */
export async function ensureEventsPartition(
  db: SqlExecutor & { transaction: <T>(run: (tx: SqlExecutor) => Promise<T>) => Promise<T> },
  dateInput: Date | string,
): Promise<string> {
  const targetDate = toUtcDateString(dateInput);
  const partitionName = `events_${targetDate.replaceAll('-', '')}`;
  const exists = async (executor: SqlExecutor) => {
    const rows = (await executor.execute(
      sql`SELECT to_regclass(${`public.${partitionName}`}) IS NOT NULL AS "present"`,
    )) as Array<{ present: boolean }>;
    return rows[0]?.present === true;
  };
  if (await exists(db)) return partitionName;
  await db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE ${users}, ${games} IN SHARE ROW EXCLUSIVE MODE`);
    if (await exists(tx)) return;
    await tx.execute(sql`SELECT ensure_events_partition(${targetDate}::date)`);
  });
  return partitionName;
}
