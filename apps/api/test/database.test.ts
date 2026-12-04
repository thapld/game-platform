import { expect, test } from 'vitest';
import { buildApp } from '../src/app.js';

test('API can query Postgres through its Drizzle connection', async () => {
  const app = buildApp();
  try {
    const rows = await app.db.execute<{ value: number }>('select 1 as value');
    expect(rows[0]?.value).toBe(1);
  } finally {
    await app.close();
  }
});
