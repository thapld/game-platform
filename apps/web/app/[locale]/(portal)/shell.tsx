'use client';

import { ArrowLeft, CarFront, Compass, Crosshair, Flame, Gamepad2, Heart, House, Puzzle, Search, Shuffle, Swords, Trophy, User, Users, Zap } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';
import { Link, usePathname } from '../../../i18n/navigation';
import { PortalAccountLink } from '../(auth)/portal-account-link';
import { ShellControls } from '../shell-controls';
import { catalogCopy, categories, type Locale } from './copy';

const categoryIcons = [Zap, CarFront, Users, Crosshair, Puzzle, Trophy, Compass];
const navBase = 'flex items-center gap-3 rounded-md px-3 py-2.5 text-label-lg hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low';
const active = 'bg-light-secondary-container text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container';
const headerButton = 'grid size-8 shrink-0 place-items-center rounded-md bg-light-surface-container-lowest shadow-sm dark:bg-dark-surface-container';

function SearchBox({ locale }: { locale: Locale }) {
  const params = useSearchParams();
  const copy = catalogCopy(locale);
  const q = params.get('q') ?? '';
  return (
    <form action={locale === 'vi' ? '/vi/browse' : '/browse'} role="search" className="flex h-9 w-full max-w-md shrink min-w-0 items-center gap-2 rounded-full bg-light-surface-container-lowest px-4 shadow-sm dark:bg-dark-surface-container">
      <input key={q} type="search" name="q" defaultValue={q} aria-label={copy.search} placeholder={copy.searchHint} maxLength={100}
        className="min-w-0 flex-1 bg-transparent text-body-md placeholder:text-light-outline dark:placeholder:text-dark-outline" />
      <button type="submit" aria-label={copy.search}><Search size={17} aria-hidden /></button>
    </form>
  );
}

export function PortalShell({ locale, brand, children }: { locale: Locale; brand: string; children: ReactNode }) {
  const pathname = usePathname();
  const t = useTranslations('Shell');
  const copy = catalogCopy(locale);
  const home = pathname === '/';
  const browse = pathname === '/browse';
  const game = pathname.startsWith('/game/');
  const profile = pathname === '/profile';
  const isPublic = home || browse || game || profile;
  const brandIcon = <span className="grid size-9 shrink-0 place-items-center rounded-md bg-light-primary text-white dark:bg-dark-primary dark:text-dark-on-primary max-lg:size-8"><Gamepad2 size={19} aria-hidden /></span>;

  if (/^\/(login|register|forgot-password|reset-password|account|studio|admin|docs)(?:\/|$)/.test(pathname)) return children;

  return (
    <div className="flex min-h-dvh">
      <nav aria-label={t('mainNavigation')} className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col self-start overflow-y-auto bg-light-surface-container-lowest shadow-sm dark:bg-dark-surface-container-lowest lg:flex">
        <Link href="/" aria-label={brand} className="flex items-center gap-3 px-gutter-lg py-5">
          {brandIcon}<span className="flex flex-col"><strong className="font-headline leading-none">{brand}</strong><span className="text-label-sm">{copy.tagline}</span></span>
        </Link>
        <div className="grid gap-1 px-3">
          <Link href="/" aria-current={home ? 'page' : undefined} className={`${navBase} ${home ? active : ''}`}><House size={17} aria-hidden />{copy.home}</Link>
          <Link href="/browse" aria-current={browse ? 'page' : undefined} className={`${navBase} ${browse ? active : ''}`}><Search size={17} aria-hidden />{copy.browse}</Link>
          {!browse && !profile && <Link href="/#trending" className={navBase}><Flame size={17} aria-hidden />{copy.trending}</Link>}
          <Link href={{ pathname: '/browse', query: { sort: 'new' } }} className={navBase}><Swords size={17} aria-hidden />{copy.new}</Link>
          <Link href="/profile" aria-current={profile ? 'page' : undefined} className={`${navBase} ${profile ? active : ''}`}><Heart size={17} aria-hidden />{locale === 'vi' ? 'Đã lưu' : 'Saved'}</Link>
        </div>
        <div className="mt-6 grid gap-1 px-3">
          <span className="px-3 text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant">{copy.categories}</span>
          {(browse ? [1, 0, 4] : [0, 1, 2, 3, 4, 5, 6]).map((index) => {
            const [id, en, vi] = categories[index];
            const Icon = categoryIcons[index];
            return <Link key={id} href={{ pathname: '/browse', query: { category: id } }} className="flex items-center gap-3 rounded-md px-3 py-2 text-body-md hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low">
              <Icon size={16} aria-hidden />{locale === 'vi' ? vi : en}
            </Link>;
          })}
        </div>
      </nav>
      <div className={`min-w-0 flex-1 ${game ? '' : 'pb-16 lg:pb-0'}`}>
        <header className={`sticky top-0 z-20 flex min-h-16 flex-wrap items-center gap-3 bg-light-surface/95 px-4 py-3 shadow-sm dark:bg-dark-surface/95 lg:flex-nowrap lg:justify-between lg:px-6 ${game ? 'max-lg:hidden' : ''} ${browse ? '' : 'lg:min-h-[68px]'}`}>
          <div className="flex min-w-0 flex-1 items-center gap-2 font-headline lg:hidden">
            {browse ? <><Link aria-label={copy.back} href="/" className={headerButton}><ArrowLeft size={17} aria-hidden /></Link>{copy.browse}</> : <>{brandIcon}{brand}</>}
          </div>
          {isPublic && <div className={`order-last w-full min-w-0 lg:order-none lg:flex-1 ${profile ? 'hidden lg:block' : ''}`}><Suspense><SearchBox locale={locale} /></Suspense></div>}
          {!browse && isPublic && <Link href="/random" prefetch={false} className="hidden items-center gap-2 rounded-md bg-light-secondary-container px-4 py-2 text-label-lg text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container lg:flex"><Shuffle size={18} aria-hidden />{copy.random}</Link>}
          <Suspense><ShellControls /></Suspense>
          {isPublic && <PortalAccountLink locale={locale} />}
        </header>
        <main>{children}</main>
      </div>
      {!game && <nav aria-label={t('mobileNavigation')} className="fixed inset-x-0 bottom-0 z-30 flex h-[58px] justify-around bg-light-surface-container-lowest px-4 shadow-lg dark:bg-dark-surface-container-lowest lg:hidden">
        <Link href="/" aria-current={home ? 'page' : undefined} className="flex min-w-16 flex-col items-center justify-center gap-0.5 text-label-sm"><House size={17} aria-hidden />{copy.home}</Link>
        <Link href="/browse" aria-current={browse ? 'page' : undefined} className="flex min-w-16 flex-col items-center justify-center gap-0.5 text-label-sm"><Search size={17} aria-hidden />{copy.browse}</Link>
        <Link href="/random" prefetch={false} className="flex min-w-16 flex-col items-center justify-center gap-0.5 text-label-sm"><Shuffle size={17} aria-hidden />{copy.random}</Link>
        <Link href="/profile" aria-current={profile ? 'page' : undefined} className="flex min-w-16 flex-col items-center justify-center gap-0.5 text-label-sm"><User size={17} aria-hidden />{locale === 'vi' ? 'Hồ sơ' : 'Profile'}</Link>
      </nav>}
    </div>
  );
}
