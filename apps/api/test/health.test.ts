import { expect, test } from 'vitest';
import { buildApp } from '../src/app.js';

test('GET /health returns a successful liveness response', async () => {
  const app = buildApp();
  try {
    const response = await app.inject('/health');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  } finally {
    await app.close();
  }
});

test('GET /api/health is available at the public proxy path', async () => {
  const app = buildApp();
  try {
    const response = await app.inject('/api/health');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  } finally {
    await app.close();
  }
});
