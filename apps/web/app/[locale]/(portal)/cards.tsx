import type { CatalogGame, CatalogCategory } from '@gp/db/catalog';
import { Link } from '../../../i18n/navigation';
import { catalogCopy, formatPlayers, type Locale } from './copy';

export const portalContent = 'mx-auto flex w-full max-w-[1360px] flex-col gap-5 px-4 py-4 lg:gap-6 lg:p-6';
export const surfaceCard = 'rounded-lg bg-light-surface-container-lowest shadow-sm dark:bg-dark-surface-container-lowest';
export const playButton = 'inline-flex items-center justify-center gap-2 rounded-md bg-light-primary px-4 py-2 text-label-md text-white shadow-sm hover:brightness-110 dark:bg-dark-primary dark:text-dark-on-primary lg:px-5 lg:py-2.5 lg:text-label-lg';

export function GameCard({ game, locale, category, browse = false, compact = false, className = '' }: {
  game: CatalogGame; locale: Locale; category?: CatalogCategory; browse?: boolean; compact?: boolean; className?: string;
}) {
  const copy = catalogCopy(locale);
  return (
    <Link href={`/game/${game.slug}`} aria-label={game.title[locale]} className={`${surfaceCard} group flex min-w-0 flex-col gap-1.5 p-2 lg:gap-2 lg:p-3 ${className}`}>
      <div className="relative aspect-video overflow-hidden rounded-md bg-light-surface-container-high dark:bg-dark-surface-container-high">
        {game.coverUrl ? <img src={game.coverUrl} srcSet={game.coverVariants ? Object.entries(game.coverVariants).map(([width, url]) => `${url} ${width}w`).join(', ') : undefined} sizes="(max-width: 767px) 50vw, 25vw" alt="" className="h-full w-full object-cover transition-transform duration-state-change group-hover:scale-105" /> : <span className="p-2 text-body-sm">{game.title[locale]}</span>}
        {game.badge && !compact && (
          <span className={`absolute left-2 top-2 rounded-full px-2.5 py-0.5 text-label-sm ${browse ? 'max-lg:hidden' : ''} ${game.badge === 'new' ? 'bg-light-primary text-white dark:bg-dark-primary dark:text-dark-on-primary' : 'bg-accent text-on-accent'}`}>
            {game.badge === 'new' ? (locale === 'vi' ? 'MỚI' : 'NEW') : game.badge.toUpperCase()}
          </span>
        )}
      </div>
      <div className="min-w-0 px-1">
        <h3 className="truncate text-label-lg lg:text-title-md">
          <span className="lg:hidden">{(game.shortTitle ?? game.title)[locale]}</span>
          <span className="hidden lg:inline">{game.title[locale]}</span>
        </h3>
        <div className={`mt-0.5 flex justify-between gap-2 text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant ${browse ? 'max-lg:mt-1.5' : ''}`}>
          {!browse && category && <span className="hidden truncate lg:inline">{category.name[locale]}</span>}
          {browse
            ? <span className="font-mono text-mono-sm">{formatPlayers(game.playerCount)} · {game.rating.toFixed(1)} ★</span>
            : !compact && <span className="whitespace-nowrap lg:font-mono">{formatPlayers(game.playerCount)} {copy.playing}</span>}
        </div>
      </div>
    </Link>
  );
}
