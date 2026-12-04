import { GameReport } from './game-report';
import { buildIdPattern, gameIdPattern, gameOriginFor, gameOriginPatternFrom } from '@gp/hosting/origin';
import { ChevronRight } from 'lucide-react';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { Link } from '../../../../../i18n/navigation';
import { absolutePath, catalogMetadata, findGame, portalOrigin } from '../../catalog';
import { GameCard, portalContent, surfaceCard } from '../../cards';
import { coverImage } from '../../cover-image';
import { catalogCopy, formatPlayers, type Locale } from '../../copy';
import { catalogAdProvider } from './ad-config';
import { LeaderboardTab } from './leaderboard-tab';
import { PlayerActions } from './player-actions';
import { CatalogPlayer } from './player';

type Props = { params: Promise<{ locale: Locale; slug: string }> };
export const revalidate = 60;
export function generateStaticParams() { return []; }

export async function generateMetadata({ params }: Props) {
  const { locale, slug } = await params;
  const data = await findGame(slug);
  if (!data) notFound();
  return catalogMetadata(locale, `/game/${slug}`, data.game.title[locale], data.game.description[locale], data.game.coverUrl);
}

function gameUrl(id: string, build: string | null) {
  // An invalid GAME_ORIGIN_PATTERN is a deployment error and throws; an unplayable game just has no URL.
  const pattern = gameOriginPatternFrom(process.env);
  if (!build || !gameIdPattern.test(id) || !buildIdPattern.test(build)) return null;
  try {
    return `${gameOriginFor(pattern, id)}/${build}/`;
  } catch {
    return null;
  }
}

export default async function GamePage({ params }: Props) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const data = await findGame(slug);
  if (!data) notFound();
  const { game, related, category } = data;
  const copy = catalogCopy(locale);
  const configuredAds = catalogAdProvider();
  const publisher = process.env.CATALOG_H5_PUBLISHER;
  const google = configuredAds === 'h5' && publisher && /^ca-pub-\d+$/.test(publisher)
    ? { publisher, testMode: process.env.CATALOG_H5_TEST === 'true' } : undefined;
  const adMode = configuredAds === 'house' || configuredAds === 'mock' ? configuredAds : 'disabled';
  const title = game.title[locale];
  const categoryLink = { pathname: '/browse', query: { category: category.id } };
  const schema = {
    '@context': 'https://schema.org', '@type': 'VideoGame', name: title, description: game.description[locale],
    url: absolutePath(locale, `/game/${slug}`), ...(game.coverUrl && { image: new URL(game.coverUrl, portalOrigin()).href }),
    genre: category.name[locale], inLanguage: locale, gamePlatform: 'Web browser',
  };

  return (
    <div className={portalContent}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, '\\u003c') }} />
      <nav aria-label={locale === 'vi' ? 'Đường dẫn' : 'Breadcrumb'} className="hidden items-center gap-2 text-label-md lg:flex">
        <Link href="/">{copy.home}</Link><ChevronRight size={14} aria-hidden /><Link href={categoryLink}>{category.name[locale]}</Link><ChevronRight size={14} aria-hidden /><span aria-current="page">{title}</span>
      </nav>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-5 lg:col-span-8 lg:gap-6">
          <CatalogPlayer key={game.id} gameId={game.id} locale={locale} title={title} image={coverImage(game, '(max-width: 1023px) 100vw, 60vw')} playerCount={game.playerCount} rating={game.rating} gameUrl={gameUrl(game.id, game.liveBuildId)} adMode={adMode} google={google} sample={game.id === 'sample'} />
          <section className={`${surfaceCard} space-y-3 p-4 lg:space-y-5 lg:p-6`}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-headline text-title-lg lg:text-headline-md"><span className="lg:hidden">{copy.aboutShort}</span><span className="hidden lg:inline">{copy.about}</span></h2>
                {game.studioName && <p className="mt-1 hidden text-body-sm lg:block">{copy.by} {game.studioName}</p>}
              </div>
              <span className="shrink-0 rounded-full bg-light-secondary-container px-3 py-1 font-mono text-mono-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">{game.rating.toFixed(1)} ★</span>
            </div>
            <p className="text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">{game.description[locale]}</p>
            {game.tags.length > 0 && <ul className="hidden flex-wrap gap-2 lg:flex">
              {game.tags.map((tag) => <li key={tag.en} className="rounded-full bg-light-surface-container-low px-4 py-1 text-label-md dark:bg-dark-surface-container">{tag[locale]}</li>)}
            </ul>}
            {game.controls.length > 0 && <div>
              <h3 className="mb-3 hidden text-title-md lg:block">{copy.controls}</h3>
              <ul className="grid grid-cols-2 gap-2 lg:gap-3">
                {game.controls.map((control) => <li key={control.keys} className={`flex items-center gap-2 rounded-md bg-light-surface-container-low px-3 py-2.5 text-body-sm dark:bg-dark-surface-container ${control.mobile ? 'lg:hidden' : 'max-lg:hidden'}`}><kbd className="rounded-sm bg-light-surface-container-lowest px-2 py-1 font-mono text-mono-sm dark:bg-dark-surface-container-high">{control.keys}</kbd><span className="truncate" title={control.label[locale]}>{control.label[locale]}</span></li>)}
              </ul>
            </div>}
          </section>
          <PlayerActions gameId={game.id} locale={locale} initialPlayerCount={game.playerCount} initialRating={game.rating} />
          <GameReport slug={game.slug} locale={locale} />
          <LeaderboardTab gameId={game.id} locale={locale} />
        </div>
        {related.length > 0 && <aside aria-label={copy.similar} className="min-w-0 space-y-3 lg:col-span-4 lg:space-y-4">
          <div className="flex items-center justify-between gap-2"><h2 className="font-headline text-title-lg lg:text-headline-md">{copy.similar}</h2><Link href={categoryLink} className="hidden text-label-md lg:inline">{copy.seeAll}</Link></div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-1">
            {related.map((item, index) => (
              <div key={item.id} className={index >= 2 ? 'max-lg:hidden' : ''}>
                <div className="lg:hidden"><GameCard game={item} locale={locale} compact /></div>
                <Link href={`/game/${item.slug}`} className={`${surfaceCard} hidden min-w-0 items-center gap-3 p-2.5 lg:flex`}>
                  {item.coverUrl && <img {...coverImage(item, "112px")} loading="lazy" fetchPriority="low" alt="" className="aspect-video w-28 shrink-0 rounded-md object-cover" />}
                  <span className="min-w-0"><strong className="block truncate text-title-md">{item.title[locale]}</strong><span className="block truncate text-body-sm">{formatPlayers(item.playerCount)} {copy.playing}</span></span>
                </Link>
              </div>
            ))}
          </div>
        </aside>}
      </div>
    </div>
  );
}
