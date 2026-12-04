'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from '../../../i18n/navigation';
import { field, panel, primary, secondary } from '../studio/model';

type Mode = 'featured' | 'house-ads' | 'reports';
type Text = { en: string; vi: string };
type Game = { id: string; title: Text; status: 'published' | 'archived'; featuredRank: number | null; liveBuildId: string | null };
type Ad = { id: string; gameId: string; title: Text; imageUrl: string; enabled: boolean };
type Report = { id: string; title: Text; detail: string; createdAt: string };

async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/qa/' + path, {
    method, cache: 'no-store',
    ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error ?? 'Request failed');
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export function Curation({ mode, locale }: { mode: Mode; locale: 'en' | 'vi' }) {
  const [games, setGames] = useState<Game[]>();
  const [ads, setAds] = useState<Ad[]>();
  const [reports, setReports] = useState<Report[]>();
  const [ranks, setRanks] = useState<string[]>(['', '', '']);
  const [editing, setEditing] = useState<Ad | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const t = (en: string, vi: string) => locale === 'vi' ? vi : en;
  const load = useCallback(async () => {
    if (mode === 'reports') {
      const { reports } = await request<{ reports: Report[] }>('reports');
      setReports(reports);
      return;
    }
    const { games } = await request<{ games: Game[] }>('admin/games');
    setGames(games);
    setRanks([0, 1, 2].map((rank) => games.find((game) => game.featuredRank === rank && game.status === 'published')?.id ?? ''));
    if (mode === 'house-ads') setAds((await request<{ ads: Ad[] }>('admin/house-ads')).ads);
  }, [mode]);
  useEffect(() => { void load().catch((error: Error) => setError(error.message)); }, [load]);

  async function mutate(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      await action();
      await load();
      setSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  function saveAd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void mutate(async () => {
      await request(editing ? 'admin/house-ads/' + editing.id : 'admin/house-ads', editing ? 'PUT' : 'POST', {
        gameId: data.get('gameId'), title: { en: data.get('en'), vi: data.get('vi') },
        imageUrl: data.get('imageUrl'), enabled: data.has('enabled'),
      });
      setEditing(undefined);
    });
  }

  const title = mode === 'featured' ? t('Featured games', 'Trò chơi nổi bật')
    : mode === 'house-ads' ? t('House ads', 'Quảng cáo nội bộ') : t('Game reports', 'Báo cáo lỗi');
  const publicGames = games?.filter(({ status }) => status === 'published') ?? [];

  return (
    <main className="mx-auto grid w-full max-w-4xl gap-4 p-4 md:p-6">
      <Link href="/admin" className="justify-self-start underline">{t('Back to QA', 'Về trang kiểm duyệt')}</Link>
      <h1 className="font-headline text-headline-md">{title}</h1>
      {error && <p role="alert" className="text-light-error dark:text-dark-error">{error}</p>}
      {saved && <p role="status">{t('Changes saved.', 'Đã lưu thay đổi.')}</p>}
      {!error && (mode === 'reports' ? !reports : !games || (mode === 'house-ads' && !ads)) && (
        <p role="status">{t('Loading…', 'Đang tải…')}</p>
      )}
      {mode === 'featured' && games && <>
        <form className={`${panel} grid gap-3`} onSubmit={(event) => {
          event.preventDefault();
          void mutate(() => request('admin/featured', 'PUT', { gameIds: ranks.filter(Boolean) }));
        }}>
          {[t('Hero game', 'Trò chơi chính'), t('Spotlight 1', 'Tiêu điểm 1'), t('Spotlight 2', 'Tiêu điểm 2')].map((label, index) => (
            <label key={label} className="grid gap-1">{label}
              <select className={field} value={ranks[index]} onChange={(event) => {
                const selected = event.currentTarget.value;
                setRanks((previous) => previous.map((rank, position) => position === index ? selected : rank));
              }}>
                <option value="">{t('None', 'Không chọn')}</option>
                {publicGames.map((game) => <option key={game.id} value={game.id}
                  disabled={ranks.some((selection, position) => position !== index && selection === game.id)}>{game.title[locale]}</option>)}
              </select>
            </label>
          ))}
          <button className={primary} disabled={busy}>{t('Save featured games', 'Lưu trò chơi nổi bật')}</button>
        </form>
        <ul className={`${panel} divide-y divide-light-outline/20`}>
          {games.map((game) => (
            <li key={game.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{game.title[locale]}</span>
              <div className="flex flex-wrap gap-2">
                {game.liveBuildId && <button className={secondary} type="button" disabled={busy}
                  onClick={() => void mutate(() => request(`admin/games/${game.id}/lifecycle`, 'POST', { action: 'rollback', currentBuildId: game.liveBuildId }))}>
                  {t('Rollback', 'Quay về bản trước')}
                </button>}
                <button className={secondary} type="button" disabled={busy}
                  onClick={() => void mutate(() => request(`admin/games/${game.id}/lifecycle`, 'POST', { action: game.status === 'archived' ? 'relist' : 'delist' }))}>
                  {game.status === 'archived' ? t('Relist', 'Đăng lại') : t('Delist', 'Gỡ khỏi danh mục')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </>}
      {mode === 'house-ads' && ads && <>
        <button type="button" className={`${primary} justify-self-start`} onClick={() => setEditing(null)}>{t('New house ad', 'Tạo quảng cáo nội bộ')}</button>
        {editing !== undefined && (
          <form key={editing?.id ?? 'new'} onSubmit={saveAd} className={`${panel} grid gap-3`}>
            <div>
              <label htmlFor="house-ad-game">{t('Game', 'Trò chơi')}</label>
              <select id="house-ad-game" name="gameId" required className={field} defaultValue={editing?.gameId ?? ''}>
                <option value="">{t('Choose a game', 'Chọn trò chơi')}</option>
                {games?.map((game) => <option key={game.id} value={game.id}>{game.title[locale]}</option>)}
              </select>
            </div>
            <label>{t('Title (EN)', 'Tiêu đề (EN)')}<input className={field} name="en" required maxLength={120} defaultValue={editing?.title.en} /></label>
            <label>{t('Title (VI)', 'Tiêu đề (VI)')}<input className={field} name="vi" required maxLength={120} defaultValue={editing?.title.vi} /></label>
            <label>{t('Image URL', 'URL ảnh')}<input className={field} name="imageUrl" required maxLength={2048} defaultValue={editing?.imageUrl} /></label>
            <label className="flex gap-2"><input type="checkbox" name="enabled" defaultChecked={editing?.enabled ?? true} />{t('Enabled', 'Đang bật')}</label>
            <div className="flex gap-2">
              <button className={primary} disabled={busy}>{t('Save ad', 'Lưu quảng cáo')}</button>
              <button type="button" className={secondary} onClick={() => setEditing(undefined)}>{t('Cancel', 'Hủy')}</button>
            </div>
          </form>
        )}
        {!ads.length && <p>{t('No house ads.', 'Chưa có quảng cáo nội bộ.')}</p>}
        {ads.map((ad) => (
          <div key={ad.id} className={`${panel} flex flex-wrap items-center justify-between gap-2`}>
            <span>{ad.title[locale]}{!ad.enabled && <span className="ml-2">({t('Disabled', 'Đang tắt')})</span>}</span>
            <div className="flex gap-2">
              <button className={secondary} type="button" onClick={() => setEditing(ad)}>{t('Edit', 'Sửa')}</button>
              <button className={secondary} type="button" disabled={busy} onClick={() => void mutate(async () => {
                await request('admin/house-ads/' + ad.id, 'DELETE');
                if (editing?.id === ad.id) setEditing(undefined);
              })}>{t('Delete', 'Xóa')}</button>
            </div>
          </div>
        ))}
      </>}
      {mode === 'reports' && reports && (reports.length ? reports.map((report) => (
        <article key={report.id} className={`${panel} grid gap-2`}>
          <h2 className="font-headline text-title-md">{report.title[locale]}</h2>
          <p className="whitespace-pre-wrap break-words">{report.detail}</p>
          <button className={`${secondary} justify-self-start`} type="button" disabled={busy}
            onClick={() => void mutate(() => request(`reports/${report.id}/resolve`, 'POST', {}))}>
            {t('Resolve report', 'Đóng báo cáo')}
          </button>
        </article>
      )) : <p>{t('No open reports.', 'Không có báo cáo đang mở.')}</p>)}
    </main>
  );
}
