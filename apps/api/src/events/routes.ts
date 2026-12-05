import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { games } from '@gp/db/catalog';
import {
  dailyGameStats, ensureEventsPartition, events, parseRevenueCsv, revenueAllocations, RevenueCsvError,
  revenueImports, toUtcDateString, type TrafficSource,
} from '@gp/db/events';
import { playSessions } from '@gp/db/player';
import { studioMembers, studios } from '@gp/db/studio';
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hasRole } from '../auth/routes.js';
import {
  analyticsQueryInput, entityId, eventBatchInput, revenueImportJsonInput, type SingleEventInput,
} from './input.js';
import { createEventRateLimiter, revenueQueue } from './queue.js';

class EventsError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new EventsError(400, `${issue.path.join('.') || 'Input'}: ${issue.message}`);
}

function normalizeBatch(body: z.infer<typeof eventBatchInput>): SingleEventInput[] {
  if (Array.isArray(body)) return body;
  if ('events' in body) return body.events;
  return [body];
}

function rate(succeeded: number, started: number): number | null {
  return started > 0 ? Number((succeeded / started).toFixed(4)) : null;
}

function averageMs(totalMs: number, launches: number): number | null {
  return launches > 0 ? Math.round(totalMs / launches) : null;
}

function shiftUtcDays(dateStr: string, deltaDays: number): string {
  const date = new Date(`${dateStr}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().slice(0, 10);
}

const referralInput = z.strictObject({ ref: z.string().trim().min(1).max(128) });
const REF_COOKIE_NAME = 'gp_ref';
const REF_MAX_AGE_SECONDS = 86_400;
const EVENT_LIMIT_PER_MIN = 120;
const AD_IMPRESSION_LIMIT_PER_MIN = 10;
const ERROR_EVENT_LIMIT_PER_MIN = 10;
const IP_LIMIT_MULTIPLIER = 10;

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function signReferralToken(ref: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const exp = nowSeconds + REF_MAX_AGE_SECONDS;
  const payload = `${ref}.${exp}`;
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyReferralToken(token: string | null, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [ref, expRaw, sig] = parts;
  const exp = Number(expRaw);
  if (!ref || !Number.isInteger(exp) || exp < nowSeconds) return null;
  const expected = createHmac('sha256', secret).update(`${ref}.${expRaw}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return ref;
}

export type EventsRoutesOptions = {
  enqueueRevenue?: (importId: string) => Promise<void>;
  rateLimitPrefix?: string;
  maxAdImpressionsPerMinute?: number;
  maxAdImpressionsPerIpPerMinute?: number;
  maxErrorEventsPerMinute?: number;
  maxErrorEventsPerIpPerMinute?: number;
};

export async function eventsRoutes(app: FastifyInstance, options: EventsRoutesOptions = {}) {
  const queue = options.enqueueRevenue ? null : revenueQueue();
  const limiter = createEventRateLimiter();
  const ensuredDates = new Set<string>();
  const inFlightDates = new Map<string, Promise<string>>();

  async function ensureDatePartition(eventDate: string): Promise<void> {
    if (ensuredDates.has(eventDate)) return;
    let pending = inFlightDates.get(eventDate);
    if (!pending) {
      pending = ensureEventsPartition(app.db, eventDate)
        .then((partitionName) => {
          ensuredDates.add(eventDate);
          return partitionName;
        })
        .finally(() => {
          inFlightDates.delete(eventDate);
        });
      inFlightDates.set(eventDate, pending);
    }
    await pending;
  }
  const refSecret = process.env.BETTER_AUTH_SECRET || process.env.EVENT_REF_SECRET || randomBytes(32).toString('base64url');
  const ratePrefix = options.rateLimitPrefix ?? 'gp:evrl';
  const adLimit = options.maxAdImpressionsPerMinute ?? AD_IMPRESSION_LIMIT_PER_MIN;
  const ipAdLimit = options.maxAdImpressionsPerIpPerMinute ?? adLimit * IP_LIMIT_MULTIPLIER;
  const ipEventLimit = EVENT_LIMIT_PER_MIN * IP_LIMIT_MULTIPLIER;
  const errorLimit = options.maxErrorEventsPerMinute ?? ERROR_EVENT_LIMIT_PER_MIN;
  const ipErrorLimit = options.maxErrorEventsPerIpPerMinute ?? errorLimit * IP_LIMIT_MULTIPLIER;
  app.addHook('onClose', async () => {
    await queue?.close();
    await limiter.close();
  });

  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_request, body, done) => done(null, body));

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof EventsError) return reply.code(error.statusCode).send({ error: error.message });
    if (error instanceof RevenueCsvError) return reply.code(400).send({ error: error.message });
    if (error && typeof error === 'object' && 'statusCode' in error
      && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'Invalid request' });
    }
    request.log.error({ err: error }, 'Events route failed');
    return reply.code(500).send({ error: 'Events request failed' });
  });

  app.post('/api/events/referral', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (request.headers.origin !== app.portalOrigin) throw new EventsError(403, 'Invalid origin');
    const { ref } = parse(referralInput, request.body);
    const [studio] = await app.db
      .select({ refCode: studios.refCode })
      .from(studios)
      .where(and(eq(studios.refCode, ref), eq(studios.status, 'approved')))
      .limit(1);
    if (studio) {
      const token = signReferralToken(studio.refCode, refSecret);
      const secure = app.portalOrigin.startsWith('https://') ? '; Secure' : '';
      reply.header(
        'Set-Cookie',
        `${REF_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${REF_MAX_AGE_SECONDS}${secure}`,
      );
    }
    return reply.code(204).send();
  });

  app.post('/api/events', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (request.headers.origin !== app.portalOrigin) throw new EventsError(403, 'Invalid origin');

    const items = normalizeBatch(parse(eventBatchInput, request.body));
    const ipKey = `${ratePrefix}:ip:${request.ip}`;
    const withinIpTotal = await limiter.consume(`${ipKey}:all`, items.length, ipEventLimit);
    if (!withinIpTotal) throw new EventsError(429, 'Too many analytics events');

    const totalAds = items.filter((item) => item.eventType === 'adImpression').length;
    if (totalAds > 0) {
      const withinIpAds = await limiter.consume(`${ipKey}:ad`, totalAds, ipAdLimit);
      if (!withinIpAds) throw new EventsError(429, 'Ad impression rate limit exceeded');
    }

    const totalErrors = items.filter((item) => item.eventType === 'error').length;
    if (totalErrors > 0 && !(await limiter.consume(`${ipKey}:error`, totalErrors, ipErrorLimit))) {
      throw new EventsError(429, 'Error event rate limit exceeded');
    }

    const user = app.portalUser ? await app.portalUser(request.headers).catch(() => null) : null;

    const distinctSessionIds = [...new Set(items.map((item) => item.sessionId).filter((id): id is string => Boolean(id)))];
    if (distinctSessionIds.length > 0) {
      const sessionRows = await app.db
        .select({
          id: playSessions.id,
          gameId: playSessions.gameId,
          userId: playSessions.userId,
          endedAt: playSessions.endedAt,
        })
        .from(playSessions)
        .where(inArray(playSessions.id, distinctSessionIds));
      const sessionById = new Map(sessionRows.map((row) => [row.id, row]));
      for (const item of items) {
        if (!item.sessionId) continue;
        const row = sessionById.get(item.sessionId);
        if (!row) throw new EventsError(404, 'Play session not found');
        if (row.endedAt) throw new EventsError(409, 'Play session already ended');
        if (row.gameId !== item.gameId) throw new EventsError(400, 'Play session game mismatch');
        if (row.userId && row.userId !== user?.id) throw new EventsError(403, 'Play session belongs to another player');
      }
    }

    const scopeCounts = new Map<string, { total: number; ads: number; errors: number }>();
    for (const item of items) {
      const scope = item.sessionId ? `sess:${item.sessionId}` : `anon:${request.ip}`;
      const bucket = scopeCounts.get(scope) ?? { total: 0, ads: 0, errors: 0 };
      bucket.total += 1;
      if (item.eventType === 'adImpression') bucket.ads += 1;
      if (item.eventType === 'error') bucket.errors += 1;
      scopeCounts.set(scope, bucket);
    }
    for (const [scope, counts] of scopeCounts) {
      const scopeKey = `${ratePrefix}:${scope}`;
      if (!(await limiter.consume(`${scopeKey}:all`, counts.total, EVENT_LIMIT_PER_MIN))) {
        throw new EventsError(429, 'Too many analytics events');
      }
      if (counts.ads > 0 && !(await limiter.consume(`${scopeKey}:ad`, counts.ads, adLimit))) {
        throw new EventsError(429, 'Ad impression rate limit exceeded');
      }
      if (counts.errors > 0 && !(await limiter.consume(`${scopeKey}:error`, counts.errors, errorLimit))) {
        throw new EventsError(429, 'Error event rate limit exceeded');
      }
    }

    const distinctGameIds = [...new Set(items.map((item) => item.gameId))];
    const gameRows = await app.db
      .select({ id: games.id, studioId: games.studioId, refCode: studios.refCode })
      .from(games)
      .leftJoin(studios, eq(studios.id, games.studioId))
      .where(and(inArray(games.id, distinctGameIds), eq(games.status, 'published')));

    const gameById = new Map(gameRows.map((row) => [row.id, row]));
    for (const gameId of distinctGameIds) {
      if (!gameById.has(gameId)) throw new EventsError(404, `Game not found: ${gameId}`);
    }

    const verifiedRef = verifyReferralToken(readCookie(request.headers.cookie, REF_COOKIE_NAME), refSecret);
    const now = new Date();
    const eventDate = toUtcDateString(now);
    await ensureDatePartition(eventDate);

    const rowsToInsert = items.map((item) => {
      const game = gameById.get(item.gameId)!;
      const matchedStudio = Boolean(verifiedRef && game.refCode && verifiedRef === game.refCode);
      const source: TrafficSource = matchedStudio ? 'studio' : 'portal';
      return {
        id: randomUUID(),
        gameId: item.gameId,
        userId: user?.id ?? null,
        sessionId: item.sessionId ?? null,
        eventType: item.eventType,
        trafficSource: source,
        refCode: matchedStudio ? game.refCode : null,
        metadata: item.metadata ?? {},
        occurredAt: now,
        eventDate,
      };
    });

    await app.db.insert(events).values(rowsToInsert);
    return reply.code(201).send({
      accepted: rowsToInsert.length,
      events: rowsToInsert.map(({ id, gameId, eventType, trafficSource, eventDate: rowDate }) => ({
        id,
        gameId,
        eventType,
        trafficSource,
        eventDate: rowDate,
      })),
    });
  });

  app.get<{ Params: { id: string } }>('/api/studio/:id/analytics', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await app.portalUser(request.headers);
    if (!user) throw new EventsError(401, 'Sign in required');

    const studioId = parse(entityId, request.params.id);
    const [membership] = await app.db
      .select({ studio: studios })
      .from(studios)
      .innerJoin(studioMembers, eq(studios.id, studioMembers.studioId))
      .where(and(eq(studios.id, studioId), eq(studioMembers.userId, user.id)));

    if (!membership) throw new EventsError(404, 'Studio not found');
    if (membership.studio.status !== 'approved') throw new EventsError(403, 'Studio approval required');

    const query = parse(analyticsQueryInput, request.query ?? {});
    const today = toUtcDateString(new Date());
    const to = query.to ?? today;
    const from = query.from ?? shiftUtcDays(to, -(query.days - 1));
    if (from > to) throw new EventsError(400, '"from" date must not exceed "to" date');

    const studioGames = await app.db
      .select({ id: games.id, slug: games.slug, title: games.title, playerCount: games.playerCount })
      .from(games)
      .where(eq(games.studioId, studioId))
      .orderBy(asc(games.slug));

    if (query.gameId && !studioGames.some((game) => game.id === query.gameId)) {
      throw new EventsError(404, 'Game not found');
    }

    const filteredGames = query.gameId ? studioGames.filter((game) => game.id === query.gameId) : studioGames;
    const gameIds = filteredGames.map((game) => game.id);

    const statsRows = gameIds.length
      ? await app.db
          .select()
          .from(dailyGameStats)
          .where(and(
            inArray(dailyGameStats.gameId, gameIds),
            gte(dailyGameStats.statDate, from),
            lte(dailyGameStats.statDate, to),
          ))
          .orderBy(asc(dailyGameStats.statDate), asc(dailyGameStats.gameId))
      : [];

    const allocationRows = gameIds.length
      ? await app.db
          .select({
            statDate: revenueAllocations.statDate,
            gameId: revenueAllocations.gameId,
            trafficSource: revenueAllocations.trafficSource,
            grossCents: revenueAllocations.grossCents,
            studioNetCents: revenueAllocations.studioNetCents,
          })
          .from(revenueAllocations)
          .innerJoin(revenueImports, eq(revenueImports.id, revenueAllocations.importId))
          .where(and(
            eq(revenueAllocations.studioId, studioId),
            inArray(revenueAllocations.gameId, gameIds),
            eq(revenueImports.status, 'completed'),
            gte(revenueAllocations.statDate, from),
            lte(revenueAllocations.statDate, to),
          ))
      : [];

    const launchRows = gameIds.length
      ? await app.db
          .select({
            gameId: events.gameId,
            eventDate: events.eventDate,
            launches: sql<number>`count(*)::int`,
            totalMs: sql<number>`coalesce(sum((${events.metadata}->>'ms')::numeric), 0)::float8`,
          })
          .from(events)
          .where(and(
            inArray(events.gameId, gameIds),
            eq(events.eventType, 'launch'),
            gte(events.eventDate, from),
            lte(events.eventDate, to),
            sql`jsonb_typeof(${events.metadata}->'ms') = 'number'`,
          ))
          .groupBy(events.gameId, events.eventDate)
      : [];

    type DailyBucket = {
      date: string;
      plays: number;
      playsPortal: number;
      playsStudio: number;
      uniquePlayers: number;
      loadsStarted: number;
      loadsSucceeded: number;
      adImpressionsPortal: number;
      adImpressionsStudio: number;
      portalRevenueCents: number;
      studioRevenueCents: number;
      launches: number;
      launchMsTotal: number;
    };

    const dailyMap = new Map<string, DailyBucket>();
    const ensureDaily = (date: string): DailyBucket => {
      let bucket = dailyMap.get(date);
      if (!bucket) {
        bucket = {
          date,
          plays: 0,
          playsPortal: 0,
          playsStudio: 0,
          uniquePlayers: 0,
          loadsStarted: 0,
          loadsSucceeded: 0,
          adImpressionsPortal: 0,
          adImpressionsStudio: 0,
          portalRevenueCents: 0,
          studioRevenueCents: 0,
          launches: 0,
          launchMsTotal: 0,
        };
        dailyMap.set(date, bucket);
      }
      return bucket;
    };

    const gameStatsMap = new Map(filteredGames.map((game) => [game.id, {
      gameId: game.id,
      slug: game.slug,
      title: game.title,
      playerCount: game.playerCount,
      plays: 0,
      uniquePlayers: 0,
      loadsStarted: 0,
      loadsSucceeded: 0,
      adImpressionsPortal: 0,
      adImpressionsStudio: 0,
      portalRevenueCents: 0,
      studioRevenueCents: 0,
      launches: 0,
      launchMsTotal: 0,
    }]));

    for (const row of statsRows) {
      const day = ensureDaily(row.statDate);
      day.plays += row.plays;
      day.playsPortal += row.playsPortal;
      day.playsStudio += row.playsStudio;
      day.uniquePlayers += row.uniquePlayers;
      day.loadsStarted += row.loadsStarted;
      day.loadsSucceeded += row.loadsSucceeded;
      day.adImpressionsPortal += row.adImpressionsPortal;
      day.adImpressionsStudio += row.adImpressionsStudio;

      const gameEntry = gameStatsMap.get(row.gameId);
      if (gameEntry) {
        gameEntry.plays += row.plays;
        gameEntry.uniquePlayers += row.uniquePlayers;
        gameEntry.loadsStarted += row.loadsStarted;
        gameEntry.loadsSucceeded += row.loadsSucceeded;
        gameEntry.adImpressionsPortal += row.adImpressionsPortal;
        gameEntry.adImpressionsStudio += row.adImpressionsStudio;
      }
    }

    for (const row of launchRows) {
      const day = ensureDaily(row.eventDate);
      day.launches += row.launches;
      day.launchMsTotal += row.totalMs;
      const gameEntry = gameStatsMap.get(row.gameId);
      if (gameEntry) {
        gameEntry.launches += row.launches;
        gameEntry.launchMsTotal += row.totalMs;
      }
    }

    let portalGrossCents = 0;
    let studioGrossCents = 0;
    let portalNetCents = 0;
    let studioNetCents = 0;

    for (const row of allocationRows) {
      const day = ensureDaily(row.statDate);
      const gameEntry = gameStatsMap.get(row.gameId);
      if (row.trafficSource === 'portal') {
        portalGrossCents += row.grossCents;
        portalNetCents += row.studioNetCents;
        day.portalRevenueCents += row.studioNetCents;
        if (gameEntry) gameEntry.portalRevenueCents += row.studioNetCents;
      } else {
        studioGrossCents += row.grossCents;
        studioNetCents += row.studioNetCents;
        day.studioRevenueCents += row.studioNetCents;
        if (gameEntry) gameEntry.studioRevenueCents += row.studioNetCents;
      }
    }

    const daily = [...dailyMap.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(({ launchMsTotal, ...day }) => ({
        ...day,
        loadSuccessRate: rate(day.loadsSucceeded, day.loadsStarted),
        averageLaunchMs: averageMs(launchMsTotal, day.launches),
        totalRevenueCents: day.portalRevenueCents + day.studioRevenueCents,
      }));
    const launchTotals = [...dailyMap.values()].reduce(
      (acc, day) => ({ launches: acc.launches + day.launches, ms: acc.ms + day.launchMsTotal }),
      { launches: 0, ms: 0 },
    );

    const totals = daily.reduce((acc, day) => {
      acc.plays += day.plays;
      acc.playsPortal += day.playsPortal;
      acc.playsStudio += day.playsStudio;
      acc.uniquePlayers += day.uniquePlayers;
      acc.loadsStarted += day.loadsStarted;
      acc.loadsSucceeded += day.loadsSucceeded;
      acc.adImpressionsPortal += day.adImpressionsPortal;
      acc.adImpressionsStudio += day.adImpressionsStudio;
      return acc;
    }, {
      plays: 0,
      playsPortal: 0,
      playsStudio: 0,
      uniquePlayers: 0,
      loadsStarted: 0,
      loadsSucceeded: 0,
      adImpressionsPortal: 0,
      adImpressionsStudio: 0,
    });

    const gameBreakdown = [...gameStatsMap.values()].map(({ launchMsTotal, ...game }) => ({
      ...game,
      loadSuccessRate: rate(game.loadsSucceeded, game.loadsStarted),
      averageLaunchMs: averageMs(launchMsTotal, game.launches),
      totalRevenueCents: game.portalRevenueCents + game.studioRevenueCents,
    }));

    return {
      studio: {
        id: membership.studio.id,
        name: membership.studio.name,
        refCode: membership.studio.refCode,
      },
      range: { from, to },
      summary: {
        ...totals,
        loadSuccessRate: rate(totals.loadsSucceeded, totals.loadsStarted),
        launches: launchTotals.launches,
        averageLaunchMs: averageMs(launchTotals.ms, launchTotals.launches),
        estimatedRevenueCents: {
          portal: portalNetCents,
          studio: studioNetCents,
          total: portalNetCents + studioNetCents,
          portalGrossCents,
          studioGrossCents,
        },
      },
      daily,
      games: gameBreakdown,
    };
  });

  app.get('/api/admin/revenue/imports', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await app.portalUser(request.headers);
    if (!user) throw new EventsError(401, 'Sign in required');
    if (!hasRole(user, ['admin'])) throw new EventsError(403, 'Admin role required');

    const rows = await app.db
      .select({
        id: revenueImports.id,
        filename: revenueImports.filename,
        status: revenueImports.status,
        rowCount: revenueImports.rowCount,
        totalGrossCents: revenueImports.totalGrossCents,
        errorMessage: revenueImports.errorMessage,
        createdAt: revenueImports.createdAt,
        processedAt: revenueImports.processedAt,
      })
      .from(revenueImports)
      .orderBy(desc(revenueImports.createdAt))
      .limit(50);

    return { imports: rows };
  });

  app.post('/api/admin/revenue/import', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = await app.portalUser(request.headers);
    if (!user) throw new EventsError(401, 'Sign in required');
    if (!hasRole(user, ['admin'])) throw new EventsError(403, 'Admin role required');
    if (request.headers.origin !== app.portalOrigin) throw new EventsError(403, 'Invalid origin');

    let csv: string;
    let filename = 'revenue-import.csv';

    if (typeof request.body === 'string') {
      if (!request.body.trim()) throw new EventsError(400, 'CSV body cannot be empty');
      if (Buffer.byteLength(request.body, 'utf8') > 1_048_576) throw new EventsError(413, 'CSV exceeds 1 MB limit');
      csv = request.body;
      const headerName = request.headers['x-filename'];
      if (typeof headerName === 'string' && headerName.trim()) filename = headerName.trim().slice(0, 255);
    } else {
      const body = parse(revenueImportJsonInput, request.body);
      csv = body.csv;
      if (body.filename) filename = body.filename;
    }

    const rows = parseRevenueCsv(csv);
    const csvGameIds = [...new Set(rows.map((row) => row.gameId).filter((id): id is string => Boolean(id)))];
    if (csvGameIds.length > 0) {
      const existingGames = await app.db
        .select({ id: games.id })
        .from(games)
        .where(inArray(games.id, csvGameIds));
      const found = new Set(existingGames.map((row) => row.id));
      const missing = csvGameIds.find((id) => !found.has(id));
      if (missing) throw new EventsError(400, `Unknown game_id in CSV: ${missing}`);
    }

    const totalGrossCents = rows.reduce((sum, row) => sum + row.grossRevenueCents, 0);
    const id = randomUUID();
    const [created] = await app.db
      .insert(revenueImports)
      .values({
        id,
        uploadedBy: user.id,
        filename,
        csvContent: csv,
        rows,
        status: 'pending',
        rowCount: rows.length,
        totalGrossCents,
      })
      .returning({
        id: revenueImports.id,
        filename: revenueImports.filename,
        status: revenueImports.status,
        rowCount: revenueImports.rowCount,
        totalGrossCents: revenueImports.totalGrossCents,
        createdAt: revenueImports.createdAt,
      });

    try {
      if (options.enqueueRevenue) await options.enqueueRevenue(id);
      else await queue!.enqueue(id);
    } catch (error) {
      request.log.error({ err: error, importId: id }, 'Revenue import enqueue failed');
      throw new EventsError(503, 'Revenue queue unavailable. Retry import.');
    }

    return reply.code(201).send({ import: created });
  });
}
