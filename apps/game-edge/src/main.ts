import pino from 'pino';
import { createGameHandler } from '@gp/hosting';
import { edgeConfig } from './config.js';
import { s3Client, s3GameStore } from './s3.js';
import { createEdgeServer } from './server.js';

const config = edgeConfig();
const client = s3Client(config);
const defaultSdkFile = import.meta.resolve('@gp/sdk/browser');
const server = createEdgeServer({
  handleGame: createGameHandler(s3GameStore(client, config.bucket), config),
  trustedProxies: config.trustedProxies,
  sdk: {
    url: config.sdkUrl,
    file: new URL(process.env.SDK_E2E_BUILD === '1' ? './e2e/sdk.js' : defaultSdkFile, defaultSdkFile),
  },
});

server.listen(config.port, config.host, () => pino().info({ host: config.host, port: config.port }, 'Game edge listening'));
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => server.close(() => client.destroy()));
}
