'use client';

import { Heart, Star, ThumbsUp, Users } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from '../../../../../i18n/navigation';
import { formatPlayers, type Locale } from '../../copy';

interface ActionsState {
  playingNow: number;
  likesCount: number;
  ratingAvg: number;
  ratingCount: number;
  favorited: boolean;
  liked: boolean;
  userRating: number | null;
}

export interface PlayerActionsProps {
  gameId: string;
  locale: Locale;
  initialPlayerCount?: number;
  initialRating?: number;
}

export function PlayerActions({ gameId, locale, initialPlayerCount = 0, initialRating = 0 }: PlayerActionsProps) {
  const vi = locale === 'vi';
  const [state, setState] = useState<ActionsState>({
    playingNow: initialPlayerCount,
    likesCount: 0,
    ratingAvg: initialRating,
    ratingCount: 0,
    favorited: false,
    liked: false,
    userRating: null,
  });
  const [busy, setBusy] = useState<'favorite' | 'like' | 'rate' | null>(null);
  const [authNeeded, setAuthNeeded] = useState(false);

  const loadActions = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(`/api/player/games/${encodeURIComponent(gameId)}/actions`, {
        cache: 'no-store',
        signal,
      });
      if (!response.ok) return;
      const data = await response.json() as ActionsState;
      setState(data);
    } catch {
      // Preserve initial fallback display if API is unreachable.
    }
  }, [gameId]);

  useEffect(() => {
    const controller = new AbortController();
    void loadActions(controller.signal);

    const refresh = () => {
      setAuthNeeded(false);
      void loadActions(controller.signal);
    };
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('gp-auth');
    channel?.addEventListener('message', refresh);
    window.addEventListener('gp-auth-refresh', refresh);

    const poll = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void fetch(`/api/player/games/${encodeURIComponent(gameId)}/playing-now`, {
        cache: 'no-store',
        signal: controller.signal,
      })
        .then((res) => res.ok ? res.json() as Promise<{ playingNow: number }> : null)
        .then((data) => {
          if (data) setState((prev) => ({ ...prev, playingNow: data.playingNow }));
        })
        .catch(() => undefined);
    }, 30_000);

    return () => {
      controller.abort();
      clearInterval(poll);
      channel?.close();
      window.removeEventListener('gp-auth-refresh', refresh);
    };
  }, [gameId, loadActions]);

  async function toggleFavorite() {
    if (busy) return;
    setBusy('favorite');
    setAuthNeeded(false);
    try {
      const response = await fetch(`/api/player/games/${encodeURIComponent(gameId)}/favorite`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ favorited: !state.favorited }),
        cache: 'no-store',
      });
      if (response.status === 401) {
        setAuthNeeded(true);
        return;
      }
      if (!response.ok) return;
      const { favorited } = await response.json() as { favorited: boolean };
      setState((prev) => ({ ...prev, favorited }));
    } finally {
      setBusy(null);
    }
  }

  async function toggleLike() {
    if (busy) return;
    setBusy('like');
    setAuthNeeded(false);
    try {
      const response = await fetch(`/api/player/games/${encodeURIComponent(gameId)}/like`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ liked: !state.liked }),
        cache: 'no-store',
      });
      if (response.status === 401) {
        setAuthNeeded(true);
        return;
      }
      if (!response.ok) return;
      const { liked, likesCount } = await response.json() as { liked: boolean; likesCount: number };
      setState((prev) => ({ ...prev, liked, likesCount }));
    } finally {
      setBusy(null);
    }
  }

  async function rate(score: number) {
    if (busy) return;
    setBusy('rate');
    setAuthNeeded(false);
    const removing = state.userRating === score;
    try {
      const response = await fetch(`/api/player/games/${encodeURIComponent(gameId)}/rating`, {
        method: removing ? 'DELETE' : 'PUT',
        ...(removing ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ score }) }),
        cache: 'no-store',
      });
      if (response.status === 401) {
        setAuthNeeded(true);
        return;
      }
      if (!response.ok) return;
      const data = await response.json() as { userRating: number | null; ratingAvg: number; ratingCount: number };
      setState((prev) => ({ ...prev, ...data }));
    } finally {
      setBusy(null);
    }
  }

  const pillBase = 'inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 py-1.5 text-label-md transition-colors duration-state-change ease-state-change disabled:opacity-60';

  return (
    <div className="flex flex-col gap-2.5 rounded-lg bg-light-surface-container-lowest p-3 shadow-sm dark:bg-dark-surface-container-lowest lg:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="playing-now-count"
            className="inline-flex min-h-9 items-center gap-2 rounded-full bg-light-secondary-container px-3 py-1 font-mono text-mono-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container"
          >
            <span className="size-2 rounded-full bg-light-primary dark:bg-dark-primary" aria-hidden />
            <Users size={14} aria-hidden />
            <span>
              {formatPlayers(state.playingNow)} {vi ? 'đang chơi' : 'playing now'}
            </span>
          </span>

          <button
            type="button"
            disabled={busy !== null}
            aria-pressed={state.favorited}
            onClick={() => void toggleFavorite()}
            className={`${pillBase} ${
              state.favorited
                ? 'bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary'
                : 'bg-light-surface-container-low text-light-on-surface hover:bg-light-surface-container-high dark:bg-dark-surface-container dark:text-dark-on-surface dark:hover:bg-dark-surface-container-high'
            }`}
          >
            <Heart size={16} fill={state.favorited ? 'currentColor' : 'none'} aria-hidden />
            <span>{state.favorited ? (vi ? 'Đã lưu' : 'Saved') : (vi ? 'Lưu game' : 'Save')}</span>
          </button>

          <button
            type="button"
            disabled={busy !== null}
            aria-pressed={state.liked}
            onClick={() => void toggleLike()}
            className={`${pillBase} ${
              state.liked
                ? 'bg-accent text-on-accent'
                : 'bg-light-surface-container-low text-light-on-surface hover:bg-light-surface-container-high dark:bg-dark-surface-container dark:text-dark-on-surface dark:hover:bg-dark-surface-container-high'
            }`}
          >
            <ThumbsUp size={16} fill={state.liked ? 'currentColor' : 'none'} aria-hidden />
            <span>{vi ? 'Thích' : 'Like'}</span>
            <span className="font-mono text-mono-sm tabular-nums">({state.likesCount})</span>
          </button>
        </div>

        <div className="flex items-center gap-2" aria-label={vi ? 'Đánh giá trò chơi' : 'Rate this game'}>
          <div className="flex items-center gap-0.5">
            {[1, 2, 3, 4, 5].map((value) => {
              const filled = (state.userRating ?? Math.round(state.ratingAvg)) >= value;
              const selected = state.userRating === value;
              return (
                <button
                  key={value}
                  type="button"
                  disabled={busy !== null}
                  aria-label={vi ? `Đánh giá ${value} sao` : `Rate ${value} out of 5`}
                  aria-pressed={selected}
                  onClick={() => void rate(value)}
                  className={`rounded-sm p-1 transition-colors duration-state-change ease-state-change disabled:opacity-60 ${
                    filled ? 'text-accent' : 'text-light-outline hover:text-accent dark:text-dark-outline'
                  }`}
                >
                  <Star size={17} fill={filled ? 'currentColor' : 'none'} aria-hidden />
                </button>
              );
            })}
          </div>
          <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {state.ratingAvg.toFixed(1)} ({state.ratingCount})
          </span>
        </div>
      </div>

      {authNeeded && (
        <p role="status" className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
          {vi ? 'Vui lòng ' : 'Please '}
          <Link href="/login" className="font-semibold text-light-primary underline dark:text-dark-primary">
            {vi ? 'đăng nhập' : 'sign in'}
          </Link>
          {vi ? ' để lưu, thích hoặc đánh giá trò chơi.' : ' to save, like, or rate games.'}
        </p>
      )}
    </div>
  );
}
