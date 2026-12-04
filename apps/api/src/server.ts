import { buildApp } from './app.js';

const origin = new URL(process.env.API_ORIGIN ?? 'http://localhost:4000');
const port = Number(process.env.PORT ?? (origin.port || 4000));
const app = buildApp();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}

try {
  const address = await app.listen({ host: process.env.HOST ?? '127.0.0.1', port });
  console.log(`API listening at ${address}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
