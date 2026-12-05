import { assertFixtureSeedAllowed } from './seed-guard.js';

assertFixtureSeedAllowed(process.env);

const [
  { connectDatabase, databaseUrl },
  { categories, games },
  { studios },
  { fixtureCategories, fixtureGames },
] = await Promise.all([
  import('@gp/db'),
  import('@gp/db/catalog'),
  import('@gp/db/studio'),
  import('./fixtures.js'),
]);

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
