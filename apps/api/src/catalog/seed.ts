import { connectDatabase, databaseUrl } from '@gp/db';
import { categories, games } from '@gp/db/catalog';
import { studios } from '@gp/db/studio';
import { fixtureCategories, fixtureGames } from './fixtures.js';
import { assertFixtureSeedAllowed } from './seed-guard.js';

assertFixtureSeedAllowed(process.env);

const { db, close } = connectDatabase(databaseUrl());
try {
  await db.transaction(async (tx) => {
    await tx.insert(studios).values({
      id: 'kinetic-fixture',
      name: 'Studio Kinetic',
      refCode: 'kinetic-fixture',
      status: 'approved',
    }).onConflictDoNothing();
    await tx.insert(categories).values(fixtureCategories).onConflictDoNothing();
    await tx.insert(games).values(fixtureGames).onConflictDoNothing();
  });
  console.log('Stitch catalog fixtures are ready');
} finally {
  await close();
}
