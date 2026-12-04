import { afterAll, beforeAll, expect, test } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { categories, games } from '@gp/db/catalog';
import { buildApp } from '../src/app.js';

const app = buildApp();
const prefix = `test-${crypto.randomUUID()}`;
const localized = (en: string, vi = en) => ({ en, vi });
const base = {
  categoryId: prefix, description: localized('Coastal motorsport'), coverUrl: '/cover.jpg',
  studioId: 'test-studio', status: 'published' as const, liveBuildId: 'test-build',
};

beforeAll(async () => {
  await app.db.insert(categories).values({ id: prefix, name: localized('Racing', 'Đua xe') });
  await app.db.insert(games).values([
    { ...base, id: prefix, slug: prefix, title: localized('Neon Drift', 'Đường đua neon') },
    { ...base, id: `${prefix}-hidden`, slug: `${prefix}-hidden`, title: localized('Neon Draft'), status: 'draft' },
  ]);
});

afterAll(async () => {
  try {
    await app.db.delete(games).where(inArray(games.id, [prefix, `${prefix}-hidden`]));
    await app.db.delete(categories).where(eq(categories.id, prefix));
  } finally {
    await app.close();
  }
});

test.each(['duong dua', 'neonn drift', 'coastal motorsport'])('finds a published game using %s', async (q) => {
  const query = new URLSearchParams({ q, category: prefix });
  const response = await app.inject(`/v1/games?${query}`);
  expect(response.statusCode).toBe(200);
  expect(response.json().games.map((game: { id: string }) => game.id)).toEqual([prefix]);
});

test('the public detail endpoint excludes drafts and returns related games for a published game', async () => {
  expect((await app.inject(`/v1/games/${prefix}-hidden`)).statusCode).toBe(404);
  const response = await app.inject(`/v1/games/${prefix}`);
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ game: { id: prefix, liveBuildId: 'test-build' }, related: expect.any(Array) });
});

test('rejects malformed catalog filters', async () => {
  expect((await app.inject('/v1/games?limit=-1')).statusCode).toBe(400);
});
