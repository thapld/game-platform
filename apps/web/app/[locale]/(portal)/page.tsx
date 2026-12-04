import { Play } from 'lucide-react';
import { setRequestLocale } from 'next-intl/server';
import { Link } from '../../../i18n/navigation';
import { catalogMetadata, listGames } from './catalog';
import { GameCard, playButton, portalContent, surfaceCard } from './cards';
import { coverImage } from './cover-image';
import { catalogCopy, formatPlayers, type Locale } from './copy';

type Props = { params: Promise<{ locale: Locale }> };
export const revalidate = 60;

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  return catalogMetadata(locale, '/', process.env.PORTAL_NAME ?? 'Kinetic Play', catalogCopy(locale).description);
}

const mobileRanks: Record<string, string> = {
  'smash-karts-arena': 'max-lg:order-1',
  'moto-x3m-canyon': 'max-lg:order-2',
  'prism-block-blast': 'max-lg:order-3',
  'sky-striker-ace': 'max-lg:order-4',
  'soccer-legends-2p': 'max-lg:order-5',
  'sunny-valley-farm': 'max-lg:order-6',
  'dungeon-dash-quest': 'max-lg:hidden',
  'rooftop-defenders': 'max-lg:hidden',
};

export default async function HomePage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const copy = catalogCopy(locale);
  const [{ games, categories, total }, { games: spotlight }, { games: ranked }] = await Promise.all([
    listGames(),
    listGames(new URLSearchParams({ featured: 'true', limit: '3' })),
    listGames(new URLSearchParams({ sort: 'trending', limit: '9' })),
  ]);
  const hero = spotlight[0] ?? games[0];
  const hasTrendData = ranked.some(({ trendingScore }) => trendingScore > 0);
  const trending = ranked.filter((game) => game.id !== hero?.id).slice(0, 8);
  const category = (id: string) => categories.find((item) => item.id === id);
  const chip = 'shrink-0 rounded-full bg-light-surface-container-lowest px-4 py-1.5 text-label-md shadow-sm dark:bg-dark-surface-container';

  return (
    <div className={`${portalContent} lg:gap-8`}>
      {hero ? (
        <section aria-label={copy.featured} className="grid min-w-0 gap-4 lg:grid-cols-12">
          <article className="relative flex min-h-[210px] flex-col justify-end overflow-hidden rounded-lg shadow-md lg:col-span-8 lg:min-h-[340px]">
            {hero.coverUrl && <img {...coverImage(hero, "(max-width: 1023px) 100vw, 60vw")} alt="" className="absolute inset-0 h-full w-full object-cover" fetchPriority="high" />}
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent" />
            <div className="relative flex flex-col items-start gap-2 p-4 text-white lg:gap-3 lg:p-6">
              <div className="flex gap-2">
                <span className="rounded-full bg-accent px-2.5 py-0.5 text-label-sm text-on-accent lg:px-3 lg:py-1 lg:text-label-md">{copy.hot}</span>
                <span className="rounded-full bg-white/90 px-2.5 py-0.5 font-mono text-mono-sm text-light-on-surface lg:px-3 lg:py-1">{formatPlayers(hero.playerCount)} <span className="lg:hidden">{copy.playing}</span><span className="hidden lg:inline">{copy.players}</span></span>
              </div>
              <h1 className="text-balance font-display text-display-lg-mobile lg:text-display-lg">{hero.title[locale]}</h1>
              <p className="hidden text-body-md lg:block">{hero.description[locale]}</p>
              <Link href={`/game/${hero.slug}`} className={`${playButton} mt-1`}><Play size={15} fill="currentColor" aria-hidden />{copy.play}</Link>
            </div>
          </article>
          <aside className={`${surfaceCard} hidden flex-col justify-start px-4 pb-4 pt-4 lg:col-span-4 lg:flex`}>
            <div className="flex items-center justify-between gap-2 pb-11">
              <h2 className="text-title-md">{copy.spotlight}</h2><span className="text-label-sm">{copy.quickPick}</span>
            </div>
            <div className="grid gap-2.5">
              {spotlight.slice(0, 3).map((game, index) => (
                <Link key={game.id} href={`/game/${game.slug}`} className={`flex min-w-0 items-center gap-3 rounded-md p-2 ${index === 0 ? 'bg-light-secondary-container/60 dark:bg-dark-secondary-container' : 'bg-light-surface-container-low dark:bg-dark-surface-container'}`}>
                  {game.coverUrl && <img {...coverImage(game, "80px")} loading="lazy" fetchPriority="low" alt="" className="h-12 w-20 shrink-0 rounded-sm object-cover" />}
                  <span className="min-w-0"><strong className="block truncate text-title-md">{game.title[locale]}</strong><span className="block truncate text-body-sm">{category(game.categoryId)?.name[locale]} · {formatPlayers(game.playerCount)} {copy.players}</span></span>
                </Link>
              ))}
            </div>
          </aside>
        </section>
      ) : <div><h1 className="font-headline text-headline-lg">{copy.all}</h1><p>{copy.noGames}</p></div>}
      {total > 0 && <>
        <nav aria-label={copy.categories} className="flex min-w-0 gap-2 overflow-x-auto pb-1 lg:gap-2.5">
          <Link href="/browse" className="shrink-0 rounded-full bg-light-primary px-4 py-1.5 text-label-md text-white dark:bg-dark-primary dark:text-dark-on-primary"><span className="lg:hidden">{copy.allShort}</span><span className="hidden lg:inline">{copy.all}</span></Link>
          {categories.slice(0, 6).map((item) => <Link key={item.id} href={{ pathname: '/browse', query: { category: item.id } }} className={`${chip} ${item.id === 'two-player' ? 'max-lg:hidden' : ''}`}>{item.name[locale]}</Link>)}
        </nav>
        <section id="trending" className="scroll-mt-20 space-y-3 lg:space-y-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-headline text-headline-md lg:text-headline-lg">{copy.trendingTitle}</h2>
            <span className="text-label-md"><span className="lg:hidden">{trending.filter((item) => hasTrendData || !mobileRanks[item.slug]?.includes('hidden')).length} game</span><span className="hidden lg:inline">{trending.length} {locale === 'vi' ? 'trò chơi' : 'games'}</span></span>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            {trending.map((game) => <GameCard key={game.id} game={game} category={category(game.categoryId)} locale={locale} className={hasTrendData ? undefined : mobileRanks[game.slug]} />)}
          </div>
        </section>
      </>}
    </div>
  );
}
