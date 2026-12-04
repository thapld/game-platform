import { contentType, lookup } from 'mime-types';
import { z } from 'zod';

function isOrigin(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && value === url.origin;
  } catch {
    return false;
  }
}

export const manifestSchema = z.strictObject({
  files: z.array(z.string()).max(5_000),
  backendOrigins: z.array(z.string().refine(isOrigin)).max(100),
});

export type Manifest = z.infer<typeof manifestSchema>;
export type HostingConfig = { portalOrigin: string; sdkUrl: string };

export function validateHostingConfig(config: HostingConfig) {
  const sdk = new URL(config.sdkUrl);
  if (!isOrigin(config.portalOrigin)
      || !isOrigin(sdk.origin) || sdk.username || sdk.password || sdk.hash || sdk.search
      || /[';,\s]/.test(config.sdkUrl) || sdk.href !== config.sdkUrl) {
    throw new Error('Invalid hosting origins or SDK URL');
  }
  return config;
}

export function assetHeaders(path: string, manifest: Manifest, config: HostingConfig) {
  validateHostingConfig(config);
  // The suffix describes transport encoding, while the underlying extension controls MIME.
  const suffix = path.match(/\.(gz|br)$/i)?.[0];
  const name = suffix ? path.slice(0, -suffix.length) : path;
  const mime = lookup(name);
  const headers = new Headers({
    'Content-Type': (mime && contentType(mime)) || 'application/octet-stream',
    'Cache-Control': name.toLowerCase().endsWith('.html') ? 'public, max-age=60' : 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': [
      `frame-ancestors ${config.portalOrigin}`,
      // Games reach portal APIs only through the host bridge (postMessage), never directly.
      ["connect-src 'self'", ...new Set(manifest.backendOrigins.filter(isOrigin))].join(' '),
      `script-src 'self' ${config.sdkUrl} 'unsafe-eval' 'wasm-unsafe-eval'`,
      "object-src 'none'",
      "base-uri 'none'",
    ].join('; '),
  });

  if (suffix) headers.set('Content-Encoding', suffix.toLowerCase() === '.br' ? 'br' : 'gzip');
  return headers;
}
