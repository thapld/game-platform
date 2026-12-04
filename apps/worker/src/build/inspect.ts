import { parse } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';
import type { BuildCheck } from '@gp/db/studio';
import { manifestSchema, type Manifest } from '@gp/hosting';
import { extractBuild, type ExtractedFile } from './extract.js';

const blockedAdDomains = [
  'adnxs.com', 'adservice.google.com', 'amazon-adsystem.com', 'applovin.com',
  'doubleclick.net', 'googlesyndication.com', 'googletagservices.com', 'imasdk.googleapis.com',
  'ironsrc.com', 'unityads.unity3d.com', 'vungle.com',
];
const htmlPath = /\.(html?|svg|xhtml)(?:\.(gz|br))?$/i;
const resourceAttributes = new Set(['href', 'src', 'action', 'formaction', 'poster', 'data']);
type Scan = { sdkLoaded: boolean; undeclared: Set<string>; ads: Set<string> };
type Config = { sdkUrl: string; backendOrigins: string[]; maxBytes: number };

function scanUrl(value: string, config: Config, scan: Scan, checkOrigin: boolean) {
  const target = value.trim();
  if (!/^(?:https?:|[/\\]{2})/i.test(target)) return;
  try {
    const sdk = new URL(config.sdkUrl);
    const url = new URL(target, sdk);
    const host = url.hostname.replace(/\.$/, '');
    if (blockedAdDomains.some((domain) => host === domain || host.endsWith('.' + domain))) scan.ads.add(host);
    if (checkOrigin && url.href !== sdk.href && !config.backendOrigins.includes(url.origin)) scan.undeclared.add(url.origin);
  } catch {
    if (checkOrigin) scan.undeclared.add('invalid external URL');
  }
}

function scanHtml(node: DefaultTreeAdapterTypes.Node, rootEntry: boolean, config: Config, scan: Scan) {
  if ('tagName' in node) {
    for (const { name, value } of node.attrs) {
      if (resourceAttributes.has(name)) scanUrl(value, config, scan, true);
      if (name === 'srcset') {
        for (const candidate of value.split(',')) scanUrl(candidate.trim().split(/\s+/)[0], config, scan, true);
      }
    }
    if (rootEntry && node.tagName === 'script' && node.namespaceURI === 'http://www.w3.org/1999/xhtml'
        && node.attrs.some(({ name, value }) => name === 'src' && value.trim() === config.sdkUrl)) {
      const type = node.attrs.find(({ name }) => name === 'type')?.value.trim().toLowerCase();
      if (!type || ['module', 'text/javascript', 'application/javascript'].includes(type)) scan.sdkLoaded = true;
    }
  }
  if ('childNodes' in node) for (const child of node.childNodes) scanHtml(child, rootEntry, config, scan);
}

function inspectSources(files: ExtractedFile[], config: Config) {
  const scan: Scan = { sdkLoaded: false, undeclared: new Set(), ads: new Set() };
  for (const { path, source } of files) {
    if (source === undefined) continue;
    if (htmlPath.test(path)) scanHtml(parse(source, { scriptingEnabled: true }), path === 'index.html', config, scan);
    // Catch literal navigation in game code. QA exercises actual runtime behavior separately.
    for (const [, url] of source.matchAll(/(?:\b(?:window\s*\.\s*)?open\s*\(|\blocation\s*(?:\.\s*(?:href\s*=|(?:assign|replace)\s*\()|=))\s*['"`]([^'"`\s<>]+)/gi)) {
      scanUrl(url, config, scan, true);
    }
    for (const [url] of source.matchAll(/(?:https?:)?\/\/[^'"\s<>`]+/gi)) scanUrl(url, config, scan, false);
  }
  return scan;
}

function check(id: string, passed: boolean, detail: string): BuildCheck {
  return { id, passed, detail };
}

export async function inspectBuild(raw: Buffer, config: Config): Promise<{
  checks: BuildCheck[]; files?: ExtractedFile[]; manifest?: Manifest;
}> {
  const checks = [check('size', raw.length > 0 && raw.length <= config.maxBytes, `${raw.length} compressed bytes`)];
  if (!checks[0].passed) return { checks };
  let files;
  try {
    files = await extractBuild(raw, config.maxBytes);
  } catch {
    checks.push(check('archive', false, 'Invalid ZIP, unsafe entry, or archive limit exceeded'));
    return { checks };
  }
  checks.push(check('archive', true, `${files.length} files extracted`));
  const index = files.some(({ path }) => path === 'index.html');
  checks.push(check('index', index, index ? 'Root index.html found' : 'Root index.html is required'));
  const scan = inspectSources(files, config);
  checks.push(
    check('sdk', scan.sdkLoaded, scan.sdkLoaded ? 'Portal SDK script found' : 'Load the configured portal SDK as a script in index.html'),
    check('links', !scan.undeclared.size, scan.undeclared.size ? `Undeclared origins: ${[...scan.undeclared].slice(0, 10).join(', ')}` : 'No undeclared literal links found'),
    check('ads', !scan.ads.size, scan.ads.size ? `Blocked ad domains: ${[...scan.ads].slice(0, 10).join(', ')}` : 'No blocked ad domains found'),
  );
  const manifest = manifestSchema.safeParse({ files: files.map(({ path }) => path), backendOrigins: config.backendOrigins });
  if (!manifest.success) checks.push(check('manifest', false, 'Invalid hosting manifest'));
  if (!checks.every(({ passed }) => passed) || !manifest.success) return { checks };
  return { checks, files, manifest: manifest.data };
}
