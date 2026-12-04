// Builds the browser SDK for this portal's PORTAL_ORIGIN and publishes it at /sdk/v1.js (D19).
// The output in public/sdk/ is generated and gitignored.
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

const sdkDir = fileURLToPath(new URL('../../../packages/sdk/', import.meta.url));
const publicDir = fileURLToPath(new URL('../public/sdk/', import.meta.url));
const outdir = await mkdtemp(join(tmpdir(), 'gp-portal-sdk-'));

try {
  const result = spawnSync(process.execPath, ['--env-file-if-exists=../../.env', 'build.mjs'], {
    cwd: sdkDir,
    env: { ...process.env, SDK_OUTDIR: outdir },
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error(`SDK build failed with exit code ${result.status ?? result.signal}`);

  await mkdir(publicDir, { recursive: true });
  // Copy then rename so a running server never serves a partially written file.
  const staged = join(publicDir, `.v1.js.${process.pid}`);
  await copyFile(join(outdir, 'sdk.js'), staged);
  await rename(staged, join(publicDir, 'v1.js'));
  console.log('Published SDK at public/sdk/v1.js');
} finally {
  await rm(outdir, { recursive: true, force: true });
}
