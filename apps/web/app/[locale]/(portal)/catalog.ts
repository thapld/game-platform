import 'server-only';
import type { CatalogDetail, CatalogPage } from '@gp/db/catalog';
import type { Metadata } from 'next';

const api = () => process.env.API_ORIGIN ?? 'http://localhost:4000';

async function getCatalog<T>(path: string, revalidate: number | false): Promise<T | null> {
  const response = await fetch(new URL(`/v1/games${path}`, api()), {
    ...(revalidate === false ? { cache: 'no-store' } : { next: { revalidate } }),
    signal: AbortSignal.timeout(5_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Catalog API returned ${response.status}`);
  return response.json() as Promise<T>;
}

export async function listGames(query = new URLSearchParams(), revalidate: number | false = 60) {
  const data = await getCatalog<CatalogPage>(`?${query}`, revalidate);
  if (!data) throw new Error('Catalog endpoint was not found');
  return data;
}

export const findGame = (slug: string) => getCatalog<CatalogDetail>(`/${encodeURIComponent(slug)}`, 60);
export const randomGame = () => getCatalog<{ slug: string }>('/random', false);
export const portalOrigin = () => process.env.PORTAL_ORIGIN ?? 'http://localhost:3000';
export const localizedPath = (locale: string, path: string) => locale === 'vi' ? `/vi${path === '/' ? '' : path}` : path;
export const absolutePath = (locale: string, path: string) => new URL(localizedPath(locale, path), portalOrigin()).href;

export function catalogMetadata(locale: string, path: string, title: string, description: string, image?: string): Metadata {
  const url = absolutePath(locale, path);
  return {
    title,
    description,
    alternates: {
      canonical: url,
      languages: { en: absolutePath('en', path), vi: absolutePath('vi', path), 'x-default': absolutePath('en', path) },
    },
    openGraph: { title, description, url, ...(image && { images: [new URL(image, portalOrigin()).href] }) },
  };
}
