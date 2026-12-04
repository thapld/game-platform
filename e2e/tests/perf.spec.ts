import { chromium, expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

test('mobile home and game pages meet the Lighthouse and SDK budgets', async ({ page }) => {
  test.setTimeout(360_000);
  const outdir = await mkdtemp(join(tmpdir(), 'gp-lighthouse-'));
  const lhci = fileURLToPath(new URL('../../node_modules/.bin/lhci', import.meta.url));
  const config = fileURLToPath(new URL('../../lighthouserc.json', import.meta.url));
  const origin = new URL(process.env.GP_SMOKE_ORIGIN!);
  const urls = ['/', '/game/neon-drift-2099'].map((path) => new URL(path, origin).href);
  const execute = promisify(execFile);
  const options = { cwd: outdir, env: { ...process.env, CHROME_PATH: chromium.executablePath() } };
  try {
    const sdk = await page.request.get(`https://127.0.0.1:${origin.port}/sdk/v1.js`, {
      headers: { host: origin.host },
    });
    expect(sdk.ok()).toBe(true);
    expect(gzipSync(await sdk.body()).byteLength).toBeLessThanOrEqual(15_000);
    await execute(lhci, ['collect', `--config=${config}`,
      '--settings.chromeFlags=--ignore-certificate-errors --no-proxy-server --host-resolver-rules="MAP play.local.test 127.0.0.1"',
      ...urls.map((url) => `--url=${url}`)], options);
    const directory = join(outdir, '.lighthouseci');
    const files = (await readdir(directory)).filter((name) => /^lhr-.*\.json$/.test(name));
    expect(files).toHaveLength(6);
    for (const file of files) {
      const result = JSON.parse(await readFile(join(directory, file), 'utf8'));
      const js = result.audits['resource-summary'].details.items.find(({ resourceType }: { resourceType: string }) => resourceType === 'script');
      console.log(`${result.finalDisplayedUrl ?? result.finalUrl}: LCP ${result.audits['largest-contentful-paint'].numericValue.toFixed(0)} ms, JS ${js.transferSize} transfer bytes`);
    }
    await execute(lhci, ['assert', `--config=${config}`], options);
  } catch (error) {
    if (error && typeof error === 'object' && 'stdout' in error) {
      console.error(error.stdout, 'stderr' in error ? error.stderr : '');
    }
    throw error;
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
});
