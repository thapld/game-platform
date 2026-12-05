import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectDatabase, databaseUrl } from '@gp/db';
import { categories } from '@gp/db/catalog';
import { defaultCategories } from './categories.js';

export type CategoriesDb = ReturnType<typeof connectDatabase>['db'];

/** Inserts the 7 canonical portal categories idempotently without touching studios or games. */
export async function bootstrapCategories(db: CategoriesDb) {
  await db.insert(categories).values(defaultCategories).onConflictDoNothing();
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const { db, close } = connectDatabase(databaseUrl());
  try {
    await bootstrapCategories(db);
    console.log(`Bootstrapped ${defaultCategories.length} canonical categories`);
  } finally {
    await close();
  }
}
