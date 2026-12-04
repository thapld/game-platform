import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { expect, test } from 'vitest';

test('both browser SDK formats fit the 15 KB gzip budget', async () => {
  const outdir = await mkdtemp(join(tmpdir(), 'gp-sdk-budget-'));
  try {
    await promisify(execFile)(process.execPath, ['build.mjs'], {
      env: { ...process.env, SDK_OUTDIR: outdir, PORTAL_ORIGIN: 'https://play.demover.site' },
    });
    for (const file of ['sdk.js', 'sdk.mjs']) {
      const bytes = gzipSync(await readFile(join(outdir, file))).length;
      expect(bytes, `${file}: ${bytes} bytes gzip`).toBeLessThanOrEqual(15_000);
    }
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
});
