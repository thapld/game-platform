'use client';

import { Check, Copy, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { muted, panel, secondary, type Locale, type Localized, type Translate } from './model';

type AnalyticsSummary = {
  plays: number;
  playsPortal: number;
  playsStudio: number;
  uniquePlayers: number;
  loadsStarted: number;
  loadsSucceeded: number;
  loadSuccessRate: number | null;
  launches: number;
  averageLaunchMs: number | null;
  adImpressionsPortal: number;
  adImpressionsStudio: number;
  estimatedRevenueCents: {
    portal: number;
    studio: number;
    total: number;
    portalGrossCents: number;
    studioGrossCents: number;
  };
};

type AnalyticsDaily = {
  date: string;
  plays: number;
  uniquePlayers: number;
  loadsStarted: number;
  loadsSucceeded: number;
  loadSuccessRate: number | null;
  launches: number;
  averageLaunchMs: number | null;
  adImpressionsPortal: number;
  adImpressionsStudio: number;
  portalRevenueCents: number;
  studioRevenueCents: number;
  totalRevenueCents: number;
};

type AnalyticsGame = {
  gameId: string;
  slug: string;
  title: Localized;
  playerCount: number;
  plays: number;
  uniquePlayers: number;
  loadsStarted: number;
  loadsSucceeded: number;
  loadSuccessRate: number | null;
  launches: number;
  averageLaunchMs: number | null;
  adImpressionsPortal: number;
  adImpressionsStudio: number;
  portalRevenueCents: number;
  studioRevenueCents: number;
  totalRevenueCents: number;
};

type StudioAnalyticsResponse = {
  studio: { id: string; name: string; refCode: string };
  range: { from: string; to: string };
  summary: AnalyticsSummary;
  daily: AnalyticsDaily[];
  games: AnalyticsGame[];
};

export function AnalyticsPanel({
  studioId,
  refCode,
  locale,
  fallbackPlayers = 0,
}: {
  studioId: string;
  refCode?: string;
  locale: Locale;
  fallbackPlayers?: number;
}) {
  const t: Translate = (en, vi) => (locale === 'vi' ? vi : en);
  const [data, setData] = useState<StudioAnalyticsResponse>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`/api/studio/${encodeURIComponent(studioId)}/analytics`, {
        cache: 'no-store',
        signal,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) {
        throw new Error(payload?.error ?? t('Could not load studio analytics.', 'Không thể tải thống kê studio.'));
      }
      if (!signal?.aborted) setData(payload as StudioAnalyticsResponse);
    } catch (err) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : t('Could not load studio analytics.', 'Không thể tải thống kê studio.'));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [studioId, locale]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const number = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' });
  const formatCents = (cents: number) => currency.format(cents / 100);
  const milliseconds = new Intl.NumberFormat(locale, { style: 'unit', unit: 'millisecond', maximumFractionDigits: 0 });
  const seconds = new Intl.NumberFormat(locale, { style: 'unit', unit: 'second', maximumFractionDigits: 1 });
  const formatLaunch = (ms: number | null | undefined) => {
    if (ms === null || ms === undefined) return '—';
    return ms < 1_000 ? milliseconds.format(ms) : seconds.format(ms / 1_000);
  };

  const summary = data?.summary;
  const effectiveRefCode = data?.studio.refCode ?? refCode ?? '';
  const referralUrl = typeof window !== 'undefined' && effectiveRefCode
    ? `${window.location.origin}/?ref=${encodeURIComponent(effectiveRefCode)}`
    : effectiveRefCode ? `/?ref=${encodeURIComponent(effectiveRefCode)}` : '';

  const playersCount = summary
    ? (summary.uniquePlayers > 0 ? summary.uniquePlayers : summary.plays > 0 ? summary.plays : fallbackPlayers)
    : fallbackPlayers;
  const loadRateText = summary && summary.loadSuccessRate !== null ? percent.format(summary.loadSuccessRate) : '—';
  const totalRevenueText = summary ? formatCents(summary.estimatedRevenueCents.total) : '—';

  async function copyReferral() {
    if (!referralUrl || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(referralUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-headline text-title-md md:text-headline-md">{t('Analytics & Revenue', 'Phân tích & Doanh thu')}</h2>
          {data && (
            <p className={`text-label-sm ${muted}`}>
              {data.range.from} – {data.range.to}
            </p>
          )}
        </div>
        <button
          type="button"
          className={secondary}
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw size={15} aria-hidden className={loading ? 'animate-spin' : ''} />
          {t('Refresh', 'Làm mới')}
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-md bg-light-error-container p-3 text-body-sm text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container">
          {error}
        </p>
      )}

      <section aria-label={t('Studio statistics', 'Thống kê Studio')} className="grid grid-cols-1 gap-3 sm:grid-cols-3 md:gap-4">
        <div className={`${panel} grid gap-2`}>
          <span className={`text-label-md ${muted}`}>{t('Players', 'Người chơi')}</span>
          <strong className="font-headline text-title-lg tabular-nums md:text-display-lg">{number.format(playersCount)}</strong>
          <span className={`text-label-sm ${muted}`}>
            {summary
              ? t(
                `${number.format(summary.plays)} plays (${number.format(summary.playsPortal)} portal · ${number.format(summary.playsStudio)} studio)`,
                `${number.format(summary.plays)} lượt chơi (${number.format(summary.playsPortal)} cổng · ${number.format(summary.playsStudio)} studio)`,
              )
              : t('30-day unique players', 'Người chơi duy nhất 30 ngày')}
          </span>
        </div>

        <div className={`${panel} grid gap-2`}>
          <span className={`text-label-md ${muted}`}>{t('Estimated revenue', 'Doanh thu ước tính')}</span>
          <strong className="font-headline text-title-lg tabular-nums md:text-display-lg">{totalRevenueText}</strong>
          <span className={`text-label-sm ${muted}`}>
            {summary
              ? t(
                `Portal 50%: ${formatCents(summary.estimatedRevenueCents.portal)} · Studio 100%: ${formatCents(summary.estimatedRevenueCents.studio)}`,
                `Cổng 50%: ${formatCents(summary.estimatedRevenueCents.portal)} · Studio 100%: ${formatCents(summary.estimatedRevenueCents.studio)}`,
              )
              : t('50% portal · 100% studio referrals', '50% cổng trò chơi · 100% lượt giới thiệu')}
          </span>
        </div>

        <div className={`${panel} grid gap-2`}>
          <span className={`text-label-md ${muted}`}>{t('Load success rate', 'Tỉ lệ tải thành công')}</span>
          <strong className="font-headline text-title-lg tabular-nums md:text-display-lg">{loadRateText}</strong>
          <span className={`text-label-sm ${muted}`}>
            {summary
              ? t(
                `${number.format(summary.loadsSucceeded)} / ${number.format(summary.loadsStarted)} loads`,
                `${number.format(summary.loadsSucceeded)} / ${number.format(summary.loadsStarted)} lượt tải`,
              )
              : t('loadingStop / loadingStart', 'loadingStop / loadingStart')}
          </span>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-light-outline/30 pt-2 dark:border-dark-outline/40">
            <span className={`text-label-md ${muted}`}>{t('Average launch time', 'Thời gian khởi chạy trung bình')}</span>
            <strong data-testid="average-launch-time" className="font-headline text-title-md tabular-nums">{formatLaunch(summary?.averageLaunchMs)}</strong>
          </div>
        </div>
      </section>

      {effectiveRefCode && (
        <section className={`${panel} flex flex-wrap items-center justify-between gap-3`}>
          <div className="min-w-0 space-y-1">
            <h3 className="font-headline text-title-md">{t('Studio referral link (100% share)', 'Liên kết giới thiệu studio (nhận 100%)')}</h3>
            <p className={`break-all font-mono text-mono-sm ${muted}`}>{referralUrl}</p>
          </div>
          <button type="button" className={secondary} onClick={() => void copyReferral()}>
            {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
            {copied ? t('Copied', 'Đã sao chép') : `?ref=${effectiveRefCode}`}
          </button>
        </section>
      )}

      {data && data.games.length > 0 && (
        <section className={`${panel} grid gap-3`}>
          <h3 className="font-headline text-title-md">{t('Performance by game', 'Hiệu suất theo trò chơi')}</h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-body-sm">
              <thead>
                <tr className={`border-b border-light-outline/30 text-label-md dark:border-dark-outline/40 ${muted}`}>
                  <th className="py-2 pr-3">{t('Game', 'Trò chơi')}</th>
                  <th className="py-2 pr-3">{t('Plays', 'Lượt chơi')}</th>
                  <th className="py-2 pr-3">{t('Load rate', 'Tỉ lệ tải')}</th>
                  <th className="py-2 pr-3">{t('Avg. launch', 'Khởi chạy TB')}</th>
                  <th className="py-2 pr-3">{t('Ad impressions (P / S)', 'Hiển thị QC (P / S)')}</th>
                  <th className="py-2 pr-3">{t('Portal (50%)', 'Cổng (50%)')}</th>
                  <th className="py-2">{t('Studio (100%)', 'Studio (100%)')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline/20 dark:divide-dark-outline/30">
                {data.games.map((game) => (
                  <tr key={game.gameId}>
                    <td className="py-2.5 pr-3 font-medium">{game.title[locale]}</td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums">{number.format(game.plays)}</td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums">
                      {game.loadSuccessRate !== null ? percent.format(game.loadSuccessRate) : '—'}
                    </td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums">{formatLaunch(game.averageLaunchMs)}</td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums">
                      {number.format(game.adImpressionsPortal)} / {number.format(game.adImpressionsStudio)}
                    </td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums">{formatCents(game.portalRevenueCents)}</td>
                    <td className="py-2.5 font-mono tabular-nums">{formatCents(game.studioRevenueCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data && data.daily.length > 0 && (
        <section className={`${panel} grid gap-3`}>
          <h3 className="font-headline text-title-md">{t('Daily breakdown', 'Chi tiết theo ngày')}</h3>
          <ul className="divide-y divide-light-outline/20 dark:divide-dark-outline/30 text-body-sm">
            {data.daily.map((day) => (
              <li key={day.date} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="font-mono text-mono-sm">{day.date}</span>
                <span className={`font-mono text-mono-sm ${muted}`}>
                  {number.format(day.plays)} {t('plays', 'lượt')} · {day.loadSuccessRate !== null ? percent.format(day.loadSuccessRate) : '—'} · {formatCents(day.totalRevenueCents)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
