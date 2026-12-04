import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { connectDatabase } from '@gp/db';
import { games } from '@gp/db/catalog';
import { gameOriginFor, manifestSchema } from '@gp/hosting';
import { and, eq, isNotNull, sql } from 'drizzle-orm';

type State = { failures: number; alerted: boolean };

export async function runSynthetic({ probe, read, save, alert }: {
  probe: () => Promise<string[]>;
  read: () => Promise<State>;
  save: (state: State) => Promise<void>;
  alert: (failures: string[]) => Promise<void>;
}) {
  const errors = await probe().catch(() => ['Published game catalog unavailable']);
  if (errors.length === 0) {
    await save({ failures: 0, alerted: false });
    return errors;
  }
  const previous = await read();
  const failures = previous.failures + 1;
  await save({ failures, alerted: previous.alerted });
  if (failures >= 2 && !previous.alerted) {
    await alert(errors);
    await save({ failures, alerted: true });
  }
  return errors;
}

async function requireHttp(url: string, contentType: RegExp, label: string) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  try {
    if (!response.ok || !contentType.test(response.headers.get('content-type') ?? '')) {
      throw new Error(`${label} returned HTTP ${response.status} or an unexpected media type`);
    }
  } finally {
    await response.body?.cancel();
  }
}

export async function probePublishedGames({ db, s3, bucket, sdkUrl, gamePattern }: {
  db: ReturnType<typeof connectDatabase>['db'];
  s3: S3Client;
  bucket: string;
  sdkUrl: string;
  gamePattern: string;
}): Promise<string[]> {
  const sample = await db.select({ id: games.id, build: games.liveBuildId }).from(games)
    .where(and(eq(games.status, 'published'), isNotNull(games.liveBuildId))).orderBy(sql`random()`).limit(3);
  const probes = [
    requireHttp(sdkUrl, /javascript/i, 'SDK'),
    ...sample.map(async ({ id, build }) => {
      const prefix = `games/${id}/${build}/`;
      await requireHttp(`${gameOriginFor(gamePattern, id)}/${build}/index.html`, /^text\/html\b/i, `${id} index`);
      const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: prefix + '__manifest.json' }), {
        abortSignal: AbortSignal.timeout(10_000),
      });
      if (!result.Body || !result.ContentLength || result.ContentLength > 6 * 1024 * 1024) {
        await result.Body?.transformToWebStream().cancel();
        throw new Error(`${id} manifest is empty or oversized`);
      }
      const manifest = manifestSchema.safeParse(JSON.parse(await result.Body.transformToString()));
      if (!manifest.success || !manifest.data.files.includes('index.html')) throw new Error(`${id} manifest is invalid`);
    }),
  ];
  return (await Promise.allSettled(probes)).flatMap((result, index) =>
    result.status === 'rejected' ? [index === 0 ? 'Portal SDK unavailable' : `${sample[index - 1].id}: index or manifest unavailable`] : []);
}
