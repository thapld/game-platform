import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

export function connectDatabase(url: string) {
  const client = postgres(url, { connect_timeout: 5 });
  return { db: drizzle(client), close: () => client.end() };
}

export function databaseUrl() {
  return process.env.DATABASE_URL ?? 'postgres://gp:gp_dev@127.0.0.1:55432/game_platform';
}
