import type { MetadataRoute } from 'next';
import { connection } from 'next/server';
import { absolutePath, listGames } from './[locale]/(portal)/catalog';

export const revalidate = 60;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const entries: MetadataRoute.Sitemap = [];
  function add(path: string, lastModified?: string) {
    const languages = { en: absolutePath('en', path), vi: absolutePath('vi', path), 'x-default': absolutePath('en', path) };
    for (const locale of ['en', 'vi'] as const) {
      entries.push({ url: languages[locale], alternates: { languages }, lastModified });
    }
  }
  add('/');
  add('/browse');
  for (let offset = 0; offset <= 10_000; offset += 100) {
    const page = await listGames(new URLSearchParams({ limit: '100', offset: String(offset) }));
    for (const game of page.games) add(`/game/${game.slug}`, game.updatedAt);
    if (offset + page.games.length >= page.total || page.games.length === 0) break;
  }
  return entries;
}
