import { createGameHandler } from '@gp/hosting';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { devConfig } from './config.js';
import { s3Client, s3GameStore } from './s3.js';

const config = devConfig();
const client = s3Client(config);
const game = createGameHandler(s3GameStore(client, config.bucket), config);
const sdk = new URL(config.sdkUrl);
const defaultSdkFile = import.meta.resolve('@gp/sdk/browser');
const sdkFile = new URL(process.env.SDK_E2E_BUILD === '1' ? './e2e/sdk.js' : defaultSdkFile, defaultSdkFile);
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200).end('ok');
      return;
    }
    if (['GET', 'HEAD'].includes(req.method ?? '') && url.origin === sdk.origin && url.pathname === sdk.pathname) {
      const body = await readFile(sdkFile);
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': body.byteLength, 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    const reply = await game(new Request(url, { method: req.method }));
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    if (reply.body) await pipeline(reply.body as NodeReadableStream<Uint8Array>, res);
    else res.end();
  } catch (error) {
    if (!res.headersSent) res.writeHead(502).end();
    else res.destroy();
    console.error(error);
  }
});

server.listen(config.port, '127.0.0.1', () => console.log(`Game edge listening on port ${config.port}`));
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => server.close(() => client.destroy()));
}
