'use client';

// TODO(design): replace temporary leaderboard tab once Stitch screen is exported

import { Trophy, User } from 'lucide-react';
import { useEffect, useState } from 'react';
import { surfaceCard } from '../../cards';
import type { Locale } from '../../copy';

export interface LeaderboardDefinition {
  id: string;
  name: { en: string; vi: string };
  min: number;
  max: number;
  sort: 'asc' | 'desc';
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  username: string;
  name?: string;
  score: number;
}

function leaderboardCopy(locale: Locale) {
  return locale === 'vi'
    ? {
        heading: 'Bảng xếp hạng',
        topTab: 'Hàng đầu',
        aroundTab: 'Thứ hạng của bạn',
        rank: 'Hạng',
        player: 'Người chơi',
        score: 'Điểm',
        loading: 'Đang tải bảng xếp hạng…',
        error: 'Không thể tải bảng xếp hạng.',
        noBoards: 'Trò chơi này chưa có bảng xếp hạng.',
        emptyScores: 'Chưa có điểm nào. Hãy chơi để lập kỷ lục đầu tiên!',
        emptyAround: 'Đăng nhập và gửi điểm để xem thứ hạng của bạn.',
        fastest: 'Thời gian thấp nhất',
        highest: 'Điểm cao nhất',
      }
    : {
        heading: 'Leaderboard',
        topTab: 'Top players',
        aroundTab: 'Your rank',
        rank: 'Rank',
        player: 'Player',
        score: 'Score',
        loading: 'Loading leaderboard…',
        error: 'Could not load leaderboard.',
        noBoards: 'This game has no leaderboards yet.',
        emptyScores: 'No scores recorded yet. Play to set the first record!',
        emptyAround: 'Sign in and submit a score to see your rank.',
        fastest: 'Lowest score wins',
        highest: 'Highest score wins',
      };
}

export function LeaderboardTab({
  gameId,
  locale,
  initialBoards,
}: {
  gameId: string;
  locale: Locale;
  initialBoards?: LeaderboardDefinition[];
}) {
  const copy = leaderboardCopy(locale);
  const [boards, setBoards] = useState<LeaderboardDefinition[]>(initialBoards ?? []);
  const [boardsLoaded, setBoardsLoaded] = useState(Boolean(initialBoards));
  const [activeBoardId, setActiveBoardId] = useState<string>(initialBoards?.[0]?.id ?? '');
  const [view, setView] = useState<'top' | 'around'>('top');
  const [entries, setEntries] = useState<LeaderboardRow[]>([]);
  const [userEntry, setUserEntry] = useState<LeaderboardRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (initialBoards) return;
    const controller = new AbortController();
    setBoardsLoaded(false);
    setFailed(false);
    void fetch(`/api/leaderboard/${encodeURIComponent(gameId)}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('Leaderboard list failed');
        return response.json() as Promise<{ boards: LeaderboardDefinition[] }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setBoards(data.boards);
        setActiveBoardId((current) => current || data.boards[0]?.id || '');
        setBoardsLoaded(true);
        if (data.boards.length === 0) setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setBoardsLoaded(true);
        setFailed(true);
        setLoading(false);
      });
    return () => controller.abort();
  }, [gameId, initialBoards]);

  useEffect(() => {
    if (!boardsLoaded || !activeBoardId) return;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);

    const endpoint = view === 'top'
      ? `/api/leaderboard/${encodeURIComponent(gameId)}/${encodeURIComponent(activeBoardId)}/top?limit=10`
      : `/api/leaderboard/${encodeURIComponent(gameId)}/${encodeURIComponent(activeBoardId)}/around`;

    void fetch(endpoint, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (view === 'around' && response.status === 401) {
          return { entries: [], userEntry: null };
        }
        if (!response.ok) throw new Error('Leaderboard fetch failed');
        return response.json() as Promise<{ entries: LeaderboardRow[]; userEntry?: LeaderboardRow | null }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setEntries(data.entries);
        setUserEntry(data.userEntry ?? null);
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailed(true);
        setLoading(false);
      });

    return () => controller.abort();
  }, [gameId, activeBoardId, boardsLoaded, view]);

  const activeBoard = boards.find((board) => board.id === activeBoardId);

  return (
    <section aria-labelledby="leaderboard-tab-heading" className={`${surfaceCard} space-y-4 p-4 lg:space-y-5 lg:p-6`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-md bg-light-secondary-container text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">
            <Trophy size={18} aria-hidden />
          </span>
          <div>
            <h2 id="leaderboard-tab-heading" className="font-headline text-title-lg lg:text-headline-md">
              {copy.heading}
            </h2>
            {activeBoard && (
              <p className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                {activeBoard.sort === 'asc' ? copy.fastest : copy.highest}
              </p>
            )}
          </div>
        </div>

        {boards.length > 0 && (
          <div role="tablist" aria-label={copy.heading} className="flex items-center gap-1.5 rounded-md bg-light-surface-container-low p-1 dark:bg-dark-surface-container">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'top'}
              onClick={() => setView('top')}
              className={`rounded-sm px-3 py-1.5 text-label-md transition-colors duration-state-change ${
                view === 'top'
                  ? 'bg-light-primary text-white dark:bg-dark-primary dark:text-dark-on-primary'
                  : 'text-light-on-surface-variant hover:text-light-on-surface dark:text-dark-on-surface-variant dark:hover:text-dark-on-surface'
              }`}
            >
              {copy.topTab}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'around'}
              onClick={() => setView('around')}
              className={`inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-label-md transition-colors duration-state-change ${
                view === 'around'
                  ? 'bg-light-primary text-white dark:bg-dark-primary dark:text-dark-on-primary'
                  : 'text-light-on-surface-variant hover:text-light-on-surface dark:text-dark-on-surface-variant dark:hover:text-dark-on-surface'
              }`}
            >
              <User size={14} aria-hidden />
              {copy.aroundTab}
            </button>
          </div>
        )}
      </div>

      {boards.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {boards.map((board) => {
            const label = board.name[locale] || board.name.en || board.id;
            const selected = board.id === activeBoardId;
            return (
              <button
                key={board.id}
                type="button"
                onClick={() => setActiveBoardId(board.id)}
                className={`rounded-full px-3.5 py-1 text-label-md transition-colors duration-state-change ${
                  selected
                    ? 'bg-light-secondary-container text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container'
                    : 'bg-light-surface-container-low text-light-on-surface-variant dark:bg-dark-surface-container dark:text-dark-on-surface-variant'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      {loading ? (
        <p className="py-6 text-center text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
          {copy.loading}
        </p>
      ) : failed ? (
        <p role="alert" className="py-6 text-center text-body-md text-light-error dark:text-dark-error">
          {copy.error}
        </p>
      ) : boards.length === 0 ? (
        <p className="py-6 text-center text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
          {copy.noBoards}
        </p>
      ) : entries.length === 0 ? (
        <p className="py-6 text-center text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
          {view === 'around' ? copy.emptyAround : copy.emptyScores}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-light-outline-variant/40 text-label-md text-light-on-surface-variant dark:border-dark-outline-variant/40 dark:text-dark-on-surface-variant">
                <th className="py-2 pr-3 font-semibold">{copy.rank}</th>
                <th className="py-2 pr-3 font-semibold">{copy.player}</th>
                <th className="py-2 text-right font-semibold">{copy.score}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant/25 dark:divide-dark-outline-variant/25">
              {entries.map((entry) => {
                const isCurrent = userEntry?.userId === entry.userId;
                return (
                  <tr
                    key={entry.userId}
                    className={isCurrent ? 'bg-light-secondary-container/45 dark:bg-dark-secondary-container/45' : ''}
                  >
                    <td className="py-2.5 pr-3">
                      <span
                        className={`inline-flex min-w-7 items-center justify-center rounded-full px-2 py-0.5 font-mono text-mono-sm ${
                          entry.rank === 1
                            ? 'bg-accent text-on-accent'
                            : 'bg-light-surface-container-low text-light-on-surface dark:bg-dark-surface-container dark:text-dark-on-surface'
                        }`}
                      >
                        #{entry.rank}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 text-body-md font-medium">
                      {entry.name || entry.username}
                    </td>
                    <td className="py-2.5 text-right font-mono text-mono-sm">
                      {entry.score.toLocaleString(locale === 'vi' ? 'vi-VN' : 'en-US')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
