import process from 'node:process';
import { URL } from 'node:url';
import { build } from 'esbuild';

const portalOrigin = process.env.PORTAL_ORIGIN ?? 'http://localhost:3000';
const url = new URL(portalOrigin);
if (!['http:', 'https:'].includes(url.protocol) || portalOrigin !== url.origin) {
  throw new Error('PORTAL_ORIGIN must be an exact HTTP(S) origin');
}

// SDK_OUTDIR lets the portal build its own copy without racing other builds of dist/.
const outdir = process.env.SDK_OUTDIR || (process.env.SDK_E2E_BUILD === '1' ? 'dist/e2e' : 'dist');

await Promise.all([
  { format: 'iife', outfile: `${outdir}/sdk.js` },
  { format: 'esm', outfile: `${outdir}/sdk.mjs` },
].map((output) => build({
  ...output,
  entryPoints: ['src/browser.ts'],
  define: { PORTAL_ORIGIN: JSON.stringify(portalOrigin) },
  bundle: true,
  minify: true,
  target: 'es2022',
})));
