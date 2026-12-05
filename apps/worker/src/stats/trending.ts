import type { connectDatabase } from '@gp/db';
import { games } from '@gp/db/catalog';
import { events, toUtcDateString } from '@gp/db/events';
import { sql } from 'drizzle-orm';

const day = 86_400_000;

export async function refreshCatalogTrends(
  db: Pick<ReturnType<typeof connectDatabase>['db'], 'transaction'>,
  now = new Date(),
) {
  const recent = new Date(now.getTime() - day);
  const week = new Date(now.getTime() - 7 * day);
  const newSince = new Date(now.getTime() - 14 * day);
  const asOf = now.toISOString();
  await db.transaction(async (tx) => {
    // Canonical D29/D39 lock order: acquire ROW EXCLUSIVE on games before reading events in the CTE
    // (conflicts with ensure_events_partition/dropEventsPartition SHARE ROW EXCLUSIVE while staying
    // compatible with concurrent FOR NO KEY UPDATE and single-row games writes).
    await tx.execute(sql`LOCK TABLE ${games} IN ROW EXCLUSIVE MODE`);
    await tx.execute(sql`
      with plays as (
        select ${events.gameId} as id,
          sum(7 - floor(extract(epoch from (${asOf}::timestamptz - ${events.occurredAt})) / 86400))::integer as score,
          count(*) filter (where ${events.occurredAt} >= ${recent.toISOString()}::timestamptz) as last_day
        from ${events}
        where ${events.eventType} = 'gameplayStart'
          and ${events.eventDate} >= ${toUtcDateString(week)}
          and ${events.eventDate} <= ${toUtcDateString(now)}
          and ${events.occurredAt} > ${week.toISOString()}::timestamptz
          and ${events.occurredAt} <= ${asOf}::timestamptz
        group by ${events.gameId}
      ), ranked as (
        select ${games.id} as id, coalesce(plays.score, 0) as score,
          coalesce(plays.last_day, 0) as last_day, ${games.firstPublishedAt} as published_at,
          row_number() over (order by coalesce(plays.last_day, 0) desc, coalesce(plays.score, 0) desc, ${games.id}) as rank,
          count(*) over () as published_count
        from ${games} left join plays on plays.id = ${games.id}
        where ${games.status} = 'published'
      ), updates as (
        select id, score, case
          when last_day > 0 and rank <= ceil(published_count / 10.0) then 'hot'
          when published_at >= ${newSince.toISOString()}::timestamptz then 'new'
          else null end as badge
        from ranked
      )
      update ${games} set trending_score = updates.score,
        badge = coalesce(updates.badge, case when ${games.badge} = '2p'
          or ${games.tags} @> '[{"en":"2 Player","vi":"2 Người chơi"}]'::jsonb then '2p' end)
      from updates where ${games.id} = updates.id
        and (${games.trendingScore} is distinct from updates.score or
          ${games.badge} is distinct from coalesce(updates.badge, case when ${games.badge} = '2p'
          or ${games.tags} @> '[{"en":"2 Player","vi":"2 Người chơi"}]'::jsonb then '2p' end))
    `);
  });
}
