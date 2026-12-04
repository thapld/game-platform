import { connectDatabase } from '@gp/db';
import { sql } from 'drizzle-orm';

if (!process.env.CATALOG_E2E_DATABASE_URL) {
  const admin = new URL(process.env.DATABASE_URL ?? '');
  if (admin.hostname !== '127.0.0.1' || admin.pathname !== '/game_platform_e2e') {
    throw new Error('Expected the local catalog test database');
  }
  admin.pathname = '/postgres';
  const { db, close } = connectDatabase(admin.href);
  try {
    const rows = await db.execute(sql`select datname from pg_database where datname = 'game_platform_e2e'`);
    if (!rows.length) await db.execute(sql`create database game_platform_e2e`);
  } finally {
    await close();
  }
}
