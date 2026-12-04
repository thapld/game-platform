import pino from 'pino';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { BlockList } from 'node:net';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { publicRequestUrl } from './proxy.js';

const log = pino();

export type EdgeServerOptions = {
  handleGame: (request: Request) => Promise<Response>;
  trustedProxies: BlockList;
  /** Serves a local SDK build when SDK_URL points at a game origin (development and E2E). */
  sdk?: { url: string; file: URL };
};

export function createEdgeServer({ handleGame, trustedProxies, sdk }: EdgeServerOptions) {
  const sdkUrl = sdk && new URL(sdk.url);
  return createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200).end('ok');
        return;
      }
      const url = publicRequestUrl(req, trustedProxies);
      if (!url) {
        res.writeHead(400).end();
        return;
      }
      if (sdk && sdkUrl && ['GET', 'HEAD'].includes(req.method ?? '') && url.origin === sdkUrl.origin && url.pathname === sdkUrl.pathname) {
        const body = await readFile(sdk.file);
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': body.byteLength, 'Cache-Control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      const reply = await handleGame(new Request(url, { method: req.method }));
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      if (reply.body) await pipeline(reply.body as NodeReadableStream<Uint8Array>, res);
      else res.end();
    } catch (error) {
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
      log.error({ err: error }, 'Game edge request failed');
    }
  });
}
