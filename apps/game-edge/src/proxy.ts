import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';

/** Loopback plus private ranges, which covers Caddy on the internal Docker network. */
export const DEFAULT_TRUSTED_PROXIES = '127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7';

function family(address: string) {
  const version = isIP(address);
  return version === 4 ? 'ipv4' : version === 6 ? 'ipv6' : null;
}

/** Parses a comma-separated list of IP addresses and CIDR ranges. An empty list trusts no proxy. */
export function trustedProxyList(value: string) {
  const list = new BlockList();
  for (const entry of value.split(',').map((item) => item.trim()).filter(Boolean)) {
    const [address = '', bits, extra] = entry.split('/');
    const type = family(address);
    const max = type === 'ipv4' ? 32 : 128;
    const prefix = bits === undefined ? max : Number(bits);
    if (!type || extra !== undefined || (bits !== undefined && !/^\d{1,3}$/.test(bits)) || prefix > max) {
      throw new Error(`Invalid GAME_EDGE_TRUSTED_PROXIES entry: ${entry}`);
    }
    list.addSubnet(address, prefix, type);
  }
  return list;
}

export function isTrustedProxy(list: BlockList, address: string | undefined) {
  const type = address ? family(address) : null;
  // BlockList matches IPv4-mapped IPv6 peers (::ffff:a.b.c.d) against IPv4 ranges.
  return Boolean(address && type && list.check(address, type));
}

function firstValue(header: string | string[] | undefined) {
  const value = Array.isArray(header) ? header[0] : header;
  const first = value?.split(',')[0]?.trim();
  return first || undefined;
}

const hostHeader = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/i;

/**
 * Reconstructs the public request URL. `X-Forwarded-Proto` and `X-Forwarded-Host` are honored only
 * when the TCP peer is a trusted proxy; otherwise they are ignored and the scheme is plain `http`.
 * Returns null for malformed hosts or request targets.
 */
export function publicRequestUrl(request: IncomingMessage, trustedProxies: BlockList) {
  const trusted = isTrustedProxy(trustedProxies, request.socket.remoteAddress);
  const forwardedProto = trusted ? firstValue(request.headers['x-forwarded-proto'])?.toLowerCase() : undefined;
  const forwardedHost = trusted ? firstValue(request.headers['x-forwarded-host']) : undefined;
  const protocol = forwardedProto ?? 'http';
  const host = forwardedHost ?? request.headers.host;
  const target = request.url ?? '';
  // Absolute-form and protocol-relative targets must not override the host.
  if ((protocol !== 'http' && protocol !== 'https') || !host || !hostHeader.test(host)
      || !target.startsWith('/') || target.startsWith('//')) return null;
  try {
    return new URL(`${protocol}://${host}${target}`);
  } catch {
    return null;
  }
}
