import { setRequestLocale } from 'next-intl/server';
import { Link } from '../../../../i18n/navigation';
import { catalogMetadata, listGames } from '../catalog';
import { GameCard, portalContent } from '../cards';
import { catalogCopy, type Locale } from '../copy';
import { BrowseSort } from './sort';

type Props = {
  params: Promise<{ locale: Locale }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params, searchParams }: Props) {
  const { locale } = await params;
  const copy = catalogCopy(locale);
  const query = await searchParams;
  return {
    ...catalogMetadata(locale, '/browse', copy.browse, copy.description),
    ...(Object.keys(query).length && { robots: { index: false, follow: true } }),
  };
}

export default async function BrowsePage({ params, searchParams }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const copy = catalogCopy(locale);
  const raw = await searchParams;
  const q = typeof raw.q === 'string' ? raw.q.trim().slice(0, 100) : '';
  const category = typeof raw.category === 'string' && /^[a-z0-9][a-z0-9-]{0,127}$/.test(raw.category) ? raw.category : undefined;
  const sort = raw.sort === 'popular' || raw.sort === 'new' ? raw.sort : 'recommended';
  const parsedPage = typeof raw.page === 'string' ? Number(raw.page) : 1;
  const page = Number.isInteger(parsedPage) ? Math.min(417, Math.max(1, parsedPage)) : 1;
  const filters = new URLSearchParams();
  if (q) filters.set('q', q);
  if (category) filters.set('category', category);
  filters.set('sort', sort);
  filters.set('offset', String((page - 1) * 24));

  const { games, categories, total } = await listGames(filters, false);
  const categoryName = categories.find((item) => item.id === category)?.name[locale];
  const racing = category === 'racing' || (locale === 'vi' && q.toLowerCase() === 'đua xe');
  const title = racing ? (locale === 'vi' ? 'Đua xe & Tốc độ' : 'Racing & Speed') : categoryName ?? (q ? `${copy.results}: ${q}` : copy.all);

  return (
    <div className={`${portalContent} max-lg:gap-4`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 lg:items-end">
        <div>
          <h1 className="text-balance font-headline text-headline-md lg:text-headline-lg">
            {(categoryName || racing) && <span className="hidden lg:inline">{copy.categories === 'Thể loại' ? 'Thể loại: ' : 'Category: '}</span>}{title}
          </h1>
          <p className="mt-1 hidden text-body-md lg:block">{locale === 'vi' ? `Hiển thị ${total} trò chơi chơi ngay trên trình duyệt` : `${total} games to play in your browser`}</p>
        </div>
        <span className="font-mono text-mono-sm lg:hidden">{total} game</span>
        <div className="hidden lg:block"><BrowseSort locale={locale} sort={sort} /></div>
      </div>
      {games.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          {games.map((game) => <GameCard key={game.id} game={game} locale={locale} browse />)}
        </div>
      ) : <p role="status" className="text-body-md">{copy.noGames}</p>}
      <div className="self-end lg:hidden"><BrowseSort locale={locale} sort={sort} /></div>
      {(page > 1 || total > page * 24) && <nav aria-label={copy.filters} className="flex gap-4">
        {page > 1 && <Link href={{ pathname: '/browse', query: { q, category, sort, page: page - 1 } }}>{copy.prev}</Link>}
        {total > page * 24 && <Link href={{ pathname: '/browse', query: { q, category, sort, page: page + 1 } }}>{copy.next}</Link>}
      </nav>}
    </div>
  );
}
