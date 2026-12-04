'use client';

import { Award, Flame, Gamepad2, Heart, History, Lock, Puzzle, Trophy, Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from '../../../../i18n/navigation';
import { portalContent, surfaceCard } from '../cards';
import { formatPlayers, type Locale } from '../copy';
import type { PlayerProfileData, ProfileAchievement } from './model';

type TabKey = 'achievements' | 'saved' | 'recent';

function initialsFor(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'GP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatMonthYear(iso: string, locale: Locale) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (locale === 'vi') {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `Tham gia từ tháng ${month}/${date.getFullYear()}`;
  }
  return `Joined ${date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}`;
}

function formatPlayTimestamp(iso: string, locale: Locale) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const yesterday = new Date(now.getTime() - 86_400_000).toDateString() === date.toDateString();
  const time = date.toLocaleTimeString(locale === 'vi' ? 'vi-VN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return `${locale === 'vi' ? 'Hôm nay' : 'Today'}, ${time}`;
  if (yesterday) return `${locale === 'vi' ? 'Hôm qua' : 'Yesterday'}, ${time}`;
  return `${date.toLocaleDateString(locale === 'vi' ? 'vi-VN' : 'en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

function formatDuration(seconds: number, locale: Locale) {
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return locale === 'vi' ? `${mins} phút` : `${mins} min`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (locale === 'vi') return rem > 0 ? `${hours} giờ ${rem} phút` : `${hours} giờ`;
  return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
}

function AchievementGlyph({ icon, unlocked }: { icon: string | null; unlocked: boolean }) {
  if (!unlocked && !icon) return <Lock size={20} aria-hidden />;
  switch (icon) {
    case 'speed':
    case 'zap':
      return <Zap size={20} aria-hidden />;
    case 'extension':
    case 'puzzle':
      return <Puzzle size={20} aria-hidden />;
    case 'local_fire_department':
    case 'flame':
      return <Flame size={20} aria-hidden />;
    case 'military_tech':
    case 'award':
      return <Award size={20} aria-hidden />;
    default:
      return <Trophy size={20} aria-hidden />;
  }
}

function AchievementCard({ item, index, locale }: { item: ProfileAchievement; index: number; locale: Locale }) {
  const vi = locale === 'vi';
  const hasProgress = item.target !== null && item.target > 1;
  const pct = hasProgress ? Math.min(100, Math.round((item.progress / item.target!) * 100)) : item.unlocked ? 100 : 0;
  const iconStyle = item.unlocked
    ? index % 3 === 0
      ? 'bg-accent text-on-accent'
      : 'bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary'
    : 'bg-light-surface-container-high text-light-on-surface-variant dark:bg-dark-surface-container-high dark:text-dark-on-surface-variant';

  return (
    <article className={`${surfaceCard} flex h-full flex-col justify-between gap-4 p-4 lg:p-5`}>
      <div className="flex items-start gap-3.5">
        <div className={`flex size-10 shrink-0 items-center justify-center rounded-md lg:size-12 ${iconStyle}`}>
          <AchievementGlyph icon={item.icon} unlocked={item.unlocked} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">{item.name[locale]}</h3>
            <span className="shrink-0 font-mono text-mono-sm text-light-primary dark:text-dark-primary lg:hidden">+{item.xp} XP</span>
          </div>
          <p className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {item.description?.[locale] || item.gameTitle[locale]}
          </p>
        </div>
      </div>

      {item.unlocked ? (
        <div className="hidden items-center justify-between pt-1 lg:flex">
          <span className="rounded-full bg-light-secondary-container px-2.5 py-0.5 text-label-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">
            {vi ? 'Đã mở khóa' : 'Unlocked'}
          </span>
          <span className="font-mono text-mono-sm tabular-nums text-light-primary dark:text-dark-primary">+{item.xp} XP</span>
        </div>
      ) : hasProgress ? (
        <div className="flex flex-col gap-2 pt-1">
          <div className="h-2 w-full overflow-hidden rounded-full bg-light-surface-container-high dark:bg-dark-surface-container-high">
            <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
          </div>
          <div className="flex items-center justify-between">
            <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {item.progress} / {item.target}
            </span>
            <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant dark:text-dark-on-surface-variant">
              +{item.xp} XP
            </span>
          </div>
        </div>
      ) : (
        <div className="hidden items-center justify-between pt-1 lg:flex">
          <span className="rounded-full bg-light-surface-container px-2.5 py-0.5 text-label-sm text-light-on-surface-variant dark:bg-dark-surface-container dark:text-dark-on-surface-variant">
            {vi ? 'Chưa mở khóa' : 'Locked'}
          </span>
          <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant dark:text-dark-on-surface-variant">+{item.xp} XP</span>
        </div>
      )}
    </article>
  );
}

export function ProfileView({
  locale,
  initialProfile,
  initialStatus,
}: {
  locale: Locale;
  initialProfile: PlayerProfileData | null;
  initialStatus: 'ok' | 'unauthenticated' | 'error';
}) {
  const vi = locale === 'vi';
  const [profile, setProfile] = useState<PlayerProfileData | null>(initialProfile);
  const [status, setStatus] = useState<'ok' | 'unauthenticated' | 'error' | 'loading'>(initialStatus);
  const [tab, setTab] = useState<TabKey>('achievements');

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/player/profile', { cache: 'no-store', signal });
      if (response.status === 401) {
        setProfile(null);
        setStatus('unauthenticated');
        return;
      }
      if (!response.ok) {
        if (!profile) setStatus('error');
        return;
      }
      const data = await response.json() as PlayerProfileData;
      setProfile(data);
      setStatus('ok');
    } catch {
      if (!signal?.aborted && !profile) setStatus('error');
    }
  }, [profile]);

  useEffect(() => {
    const controller = new AbortController();
    if (status === 'error' || status === 'loading') {
      void refresh(controller.signal);
    }
    const onAuthChange = () => void refresh(controller.signal);
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('gp-auth');
    channel?.addEventListener('message', onAuthChange);
    window.addEventListener('gp-auth-refresh', onAuthChange);
    return () => {
      controller.abort();
      channel?.close();
      window.removeEventListener('gp-auth-refresh', onAuthChange);
    };
  }, [refresh, status]);

  if (status === 'unauthenticated') {
    return (
      <div className={portalContent}>
        <section className={`${surfaceCard} mx-auto flex w-full max-w-lg flex-col items-center gap-4 p-6 text-center lg:p-8`}>
          <div className="flex size-16 items-center justify-center rounded-full bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary">
            <Gamepad2 size={28} aria-hidden />
          </div>
          <h1 className="font-headline text-headline-md lg:text-headline-lg">
            {vi ? 'Đăng nhập để xem hồ sơ' : 'Sign in to view your profile'}
          </h1>
          <p className="text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {vi
              ? 'Theo dõi cấp độ XP, huy hiệu thành tích, game đã lưu và lịch sử chơi gần đây.'
              : 'Track your XP level, unlocked achievements, saved games, and recent play history.'}
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-1">
            <Link
              href="/login"
              className="inline-flex items-center justify-center rounded-md bg-light-primary px-5 py-2.5 text-label-lg text-light-on-primary shadow-sm dark:bg-dark-primary dark:text-dark-on-primary"
            >
              {vi ? 'Đăng nhập' : 'Sign in'}
            </Link>
            <Link
              href="/browse"
              className="inline-flex items-center justify-center rounded-md bg-light-secondary-container px-5 py-2.5 text-label-lg text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container"
            >
              {vi ? 'Khám phá game' : 'Browse games'}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (status === 'error' || !profile) {
    return (
      <div className={portalContent}>
        <section className={`${surfaceCard} flex flex-col items-start gap-3 p-6`}>
          <h1 className="font-headline text-headline-md">{vi ? 'Hồ sơ người chơi' : 'Player Profile'}</h1>
          <p role="alert" className="text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {vi ? 'Không thể tải thông tin hồ sơ lúc này.' : 'Could not load your profile right now.'}
          </p>
          <button
            type="button"
            onClick={() => {
              setStatus('loading');
              void refresh();
            }}
            className="rounded-md bg-light-primary px-4 py-2 text-label-md text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary"
          >
            {vi ? 'Thử lại' : 'Retry'}
          </button>
        </section>
      </div>
    );
  }

  const { user, level, xp, nextLevelXp, stats, achievements, favorites, recentPlays } = profile;
  const xpPercent = Math.min(100, Math.max(0, Math.round((xp / Math.max(1, nextLevelXp)) * 100)));
  const xpFormatted = `${xp.toLocaleString('en-US')} / ${nextLevelXp.toLocaleString('en-US')} XP`;
  const joinedLabel = formatMonthYear(user.createdAt, locale);

  const tabButton = (active: boolean) =>
    `shrink-0 inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 lg:px-4 lg:py-2 text-label-md shadow-sm transition-colors duration-state-change ease-state-change ${
      active
        ? 'bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary'
        : 'bg-light-surface-container-lowest text-light-on-surface hover:bg-light-surface-container-high dark:bg-dark-surface-container dark:text-dark-on-surface dark:hover:bg-dark-surface-container-high'
    }`;

  return (
    <div className={portalContent}>
      {/* Player Identity & Stats Banner */}
      <section
        aria-label={vi ? 'Thông tin người chơi' : 'Player overview'}
        className="flex flex-col justify-between gap-4 rounded-lg bg-light-surface-container-lowest p-4 shadow-md dark:bg-dark-surface-container-lowest lg:flex-row lg:items-center lg:gap-6 lg:p-6"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-4 lg:flex-row lg:items-center lg:gap-5">
          <div className="flex items-center gap-3.5 lg:gap-5">
            <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-full bg-light-primary font-display text-title-lg text-light-on-primary shadow-sm dark:bg-dark-primary dark:text-dark-on-primary lg:size-20 lg:text-headline-lg">
              {user.image ? (
                <img src={user.image} alt={user.name} className="size-full object-cover" />
              ) : (
                initialsFor(user.name)
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-1 lg:gap-2">
              <div className="flex flex-wrap items-center gap-2 lg:gap-2.5">
                <h1 className="truncate font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface lg:text-headline-lg">
                  {user.name}
                </h1>
                <span className="rounded-full bg-accent px-2.5 py-0.5 text-label-sm text-on-accent lg:px-3 lg:text-label-md">
                  {vi ? `Cấp ${level}` : `Level ${level}`}
                </span>
                <span className="hidden text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant lg:inline">
                  @{user.username}
                </span>
              </div>
              <p className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant lg:text-body-md">
                <span className="lg:hidden">@{user.username}{joinedLabel ? ` • ${joinedLabel}` : ''}</span>
                <span className="hidden lg:inline">{joinedLabel}</span>
              </p>
              {/* Desktop XP Bar */}
              <div className="hidden max-w-md items-center gap-3 pt-0.5 lg:flex">
                <div
                  role="progressbar"
                  aria-valuenow={xp}
                  aria-valuemin={0}
                  aria-valuemax={nextLevelXp}
                  aria-label={vi ? 'Tiến độ kinh nghiệm' : 'XP progress'}
                  className="h-2.5 flex-1 overflow-hidden rounded-full bg-light-surface-container-high dark:bg-dark-surface-container-high"
                >
                  <div className="h-full rounded-full bg-light-primary dark:bg-dark-primary" style={{ width: `${xpPercent}%` }} />
                </div>
                <span className="shrink-0 font-mono text-mono-sm tabular-nums text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  {xpFormatted}
                </span>
              </div>
            </div>
          </div>

          {/* Mobile XP Bar */}
          <div className="flex flex-col gap-1.5 lg:hidden">
            <div className="flex items-center justify-between">
              <span className="text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                {vi ? `Tiến độ cấp ${level + 1}` : `Level ${level + 1} progress`}
              </span>
              <span className="font-mono text-mono-sm tabular-nums text-light-on-surface dark:text-dark-on-surface">
                {xpFormatted}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-light-surface-container-high dark:bg-dark-surface-container-high">
              <div className="h-full rounded-full bg-light-primary dark:bg-dark-primary" style={{ width: `${xpPercent}%` }} />
            </div>
          </div>
        </div>

        {/* 3 Key Player Metrics */}
        <div className="grid shrink-0 grid-cols-3 gap-2 lg:gap-3">
          <div className="flex flex-col items-center gap-0.5 rounded-md bg-light-surface-container-low p-2.5 dark:bg-dark-surface-container lg:items-start lg:px-4 lg:py-3">
            <span className="font-headline text-title-md tabular-nums text-light-on-surface dark:text-dark-on-surface lg:text-headline-md">
              {stats.gamesPlayed}
            </span>
            <span className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <span className="lg:hidden">{vi ? 'Đã chơi' : 'Played'}</span>
              <span className="hidden lg:inline">{vi ? 'Game đã chơi' : 'Games played'}</span>
            </span>
          </div>
          <div className="flex flex-col items-center gap-0.5 rounded-md bg-light-surface-container-low p-2.5 dark:bg-dark-surface-container lg:items-start lg:px-4 lg:py-3">
            <span className="font-headline text-title-md tabular-nums text-light-on-surface dark:text-dark-on-surface lg:text-headline-md">
              {stats.achievementsUnlocked}
            </span>
            <span className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {vi ? 'Thành tích' : 'Achievements'}
            </span>
          </div>
          <div className="flex flex-col items-center gap-0.5 rounded-md bg-light-surface-container-low p-2.5 dark:bg-dark-surface-container lg:items-start lg:px-4 lg:py-3">
            <span className="font-headline text-title-md tabular-nums text-light-on-surface dark:text-dark-on-surface lg:text-headline-md">
              {stats.playHours}h
            </span>
            <span className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {vi ? 'Giờ chơi' : 'Play hours'}
            </span>
          </div>
        </div>
      </section>

      {/* Profile Section Tabs */}
      <div role="tablist" aria-label={vi ? 'Danh mục hồ sơ' : 'Profile sections'} className="flex items-center gap-2 overflow-x-auto pb-1 lg:gap-2.5">
        <button
          role="tab"
          id="tab-achievements"
          type="button"
          aria-selected={tab === 'achievements'}
          aria-controls="panel-achievements"
          onClick={() => setTab('achievements')}
          className={tabButton(tab === 'achievements')}
        >
          <Trophy size={16} aria-hidden />
          <span>{vi ? `Thành tích (${stats.achievementsUnlocked})` : `Achievements (${stats.achievementsUnlocked})`}</span>
        </button>

        <button
          role="tab"
          id="tab-saved"
          type="button"
          aria-selected={tab === 'saved'}
          aria-controls="panel-saved"
          onClick={() => setTab('saved')}
          className={tabButton(tab === 'saved')}
        >
          <Heart size={16} aria-hidden />
          <span className="lg:hidden">{vi ? `Đã lưu (${favorites.length})` : `Saved (${favorites.length})`}</span>
          <span className="hidden lg:inline">{vi ? `Game đã lưu (${favorites.length})` : `Saved games (${favorites.length})`}</span>
        </button>

        <button
          role="tab"
          id="tab-recent"
          type="button"
          aria-selected={tab === 'recent'}
          aria-controls="panel-recent"
          onClick={() => setTab('recent')}
          className={tabButton(tab === 'recent')}
        >
          <History size={16} aria-hidden />
          <span>{vi ? 'Chơi gần đây' : 'Recent plays'}</span>
        </button>
      </div>

      {/* Tab Panel 1: Achievements */}
      {tab === 'achievements' && (
        <section id="panel-achievements" role="tabpanel" aria-labelledby="tab-achievements" className="flex flex-col gap-4">
          <div className="hidden items-baseline justify-between gap-2 lg:flex">
            <h2 className="font-headline text-title-lg lg:text-headline-md">
              {vi ? 'Huy hiệu & Thành tích' : 'Badges & Achievements'}
            </h2>
            <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {vi
                ? `${stats.achievementsUnlocked} / ${stats.achievementsTotal} đã mở khóa`
                : `${stats.achievementsUnlocked} / ${stats.achievementsTotal} unlocked`}
            </span>
          </div>
          {achievements.length > 0 ? (
            <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-2 lg:grid-cols-3 lg:gap-6">
              {achievements.map((item, index) => (
                <AchievementCard key={`${item.gameId}:${item.id}`} item={item} index={index} locale={locale} />
              ))}
            </div>
          ) : (
            <div className={`${surfaceCard} flex flex-col items-start gap-2 p-5 text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant`}>
              <p>{vi ? 'Chưa có thành tích nào. Hãy chơi một trò chơi để bắt đầu mở khóa huy hiệu!' : 'No achievements yet. Jump into a game to start unlocking badges!'}</p>
              <Link href="/browse" className="text-label-md text-light-primary underline dark:text-dark-primary">
                {vi ? 'Khám phá trò chơi' : 'Browse games'}
              </Link>
            </div>
          )}
        </section>
      )}

      {/* Tab Panel 2: Saved Games */}
      {tab === 'saved' && (
        <section id="panel-saved" role="tabpanel" aria-labelledby="tab-saved" className="flex flex-col gap-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-headline text-title-lg lg:text-headline-md">
              {vi ? 'Game đã lưu' : 'Saved games'}
            </h2>
            <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {vi ? `${favorites.length} trò chơi` : `${favorites.length} games`}
            </span>
          </div>
          {favorites.length > 0 ? (
            <div className="grid grid-cols-2 items-stretch gap-3 lg:grid-cols-4 lg:gap-6">
              {favorites.map((fav) => (
                <Link
                  key={fav.gameId}
                  href={`/game/${fav.slug}`}
                  className={`${surfaceCard} group flex h-full flex-col gap-2 p-2 transition-transform duration-state-change ease-state-change hover:-translate-y-1 hover:shadow-lg lg:gap-2.5 lg:p-3`}
                >
                  <div className="relative aspect-video w-full overflow-hidden rounded-md bg-light-surface-container dark:bg-dark-surface-container">
                    {fav.coverUrl ? (
                      <img src={fav.coverUrl} alt={fav.title[locale]} className="size-full object-cover" />
                    ) : (
                      <span className="flex size-full items-center justify-center p-2 text-body-sm">{fav.title[locale]}</span>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col justify-between gap-1 px-1">
                    <h3 className="truncate font-title text-label-lg text-light-on-surface dark:text-dark-on-surface lg:text-title-md">
                      {fav.title[locale]}
                    </h3>
                    <span className="truncate text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      {fav.categoryName[locale]} · {formatPlayers(fav.playerCount)} {vi ? 'chơi' : 'playing'}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div className={`${surfaceCard} flex flex-col items-start gap-2 p-5 text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant`}>
              <p>{vi ? 'Bạn chưa lưu trò chơi nào.' : 'You have not saved any games yet.'}</p>
              <Link href="/browse" className="text-label-md text-light-primary underline dark:text-dark-primary">
                {vi ? 'Tìm game yêu thích' : 'Find games to save'}
              </Link>
            </div>
          )}
        </section>
      )}

      {/* Tab Panel 3: Recent Plays */}
      {tab === 'recent' && (
        <section id="panel-recent" role="tabpanel" aria-labelledby="tab-recent" className="flex flex-col gap-4">
          <h2 className="font-headline text-title-lg lg:text-headline-md">
            {vi ? 'Lịch sử chơi gần đây' : 'Recent play history'}
          </h2>
          {recentPlays.length > 0 ? (
            <div className="flex flex-col gap-3">
              {recentPlays.map((play) => (
                <div
                  key={play.sessionId}
                  className={`${surfaceCard} flex items-center justify-between gap-4 p-3.5`}
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div className="aspect-video w-20 shrink-0 overflow-hidden rounded-md bg-light-surface-container dark:bg-dark-surface-container sm:w-24">
                      {play.coverUrl ? (
                        <img src={play.coverUrl} alt={play.title[locale]} className="size-full object-cover" />
                      ) : null}
                    </div>
                    <div className="min-w-0">
                      <h3 className="truncate font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                        {play.title[locale]}
                      </h3>
                      <p className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        {formatPlayTimestamp(play.startedAt, locale)} • {formatDuration(play.durationSeconds, locale)}
                      </p>
                    </div>
                  </div>
                  <Link
                    href={`/game/${play.slug}`}
                    className="shrink-0 rounded-md bg-light-primary px-4 py-2 text-label-md text-light-on-primary transition-colors duration-state-change ease-state-change hover:bg-light-primary-container dark:bg-dark-primary dark:text-dark-on-primary"
                  >
                    {vi ? 'Chơi tiếp' : 'Play again'}
                  </Link>
                </div>
              ))}
            </div>
          ) : (
            <div className={`${surfaceCard} flex flex-col items-start gap-2 p-5 text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant`}>
              <p>{vi ? 'Chưa có lịch sử chơi gần đây.' : 'No recent play sessions yet.'}</p>
              <Link href="/" className="text-label-md text-light-primary underline dark:text-dark-primary">
                {vi ? 'Quay lại trang chủ' : 'Back to home'}
              </Link>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
