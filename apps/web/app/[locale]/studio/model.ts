import type { GameDisplayMode, GamePlaybackSettings } from '../game-frame';

export type { GameDisplayMode, GamePlaybackSettings };
export type Locale = 'en' | 'vi';
export type Localized = Record<Locale, string>;
export type Translate = (en: string, vi: string) => string;
export type Studio = { id: string; name: string; refCode: string; status: 'pending' | 'approved' | 'rejected' };
export type Category = { id: string; name: Localized };
export type Control = { keys: string; label: Localized; mobile?: boolean };
export type Achievement = { id: string; name: Localized; xp: number };
export type Leaderboard = { id: string; name: Localized; min: number; max: number; sort: 'asc' | 'desc' };
export type Metadata = {
  title: Localized; shortTitle: Localized | null; description: Localized; categoryId: string; coverUrl: string;
  tags: Localized[]; controls: Control[]; backendOrigins: string[]; achievements: Achievement[]; leaderboards: Leaderboard[];
};
export type Game = {
  id: string; studioId: string; slug: string; title: Localized; liveBuildId: string | null; playerCount: number;
  coverUrl?: string; status?: 'draft' | 'published' | 'archived'; updatedAt?: string;
};
export type Build = {
  id: string; gameId: string; version: string; size: number;
  status: 'pending_upload' | 'uploaded' | 'checking' | 'ready_for_review' | 'in_review' | 'changes_requested' | 'approved' | 'rejected';
  checks: { id: string; passed: boolean; detail?: string }[];
  reviewNotes: string | null;
  studioTestedAt: string | null;
  createdAt?: string;
};
export type GameDetail = {
  game: Game & Metadata;
  settings: GamePlaybackSettings;
  builds: Build[];
  maxBuildBytes: number;
};
export type Dashboard = { studios: Studio[]; games: Game[]; builds: Build[]; categories: Category[]; maxBuildBytes: number; agreementVersion: string };
export const pendingBuildStatuses = new Set<Build['status']>(['uploaded', 'checking']);
export const BUILD_VERSION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$/;

export function buildStatusText(status: Build['status'], t: Translate, live: boolean) {
  switch (status) {
    case 'pending_upload': return t('Awaiting upload', 'Chờ tải lên');
    case 'uploaded': return t('Queued', 'Trong hàng đợi');
    case 'checking': return t('Checking', 'Đang kiểm tra');
    case 'ready_for_review': return t('Ready for preview', 'Sẵn sàng chơi thử');
    case 'in_review': return t('In QA', 'Đang duyệt');
    case 'changes_requested': return t('Changes requested', 'Cần chỉnh sửa');
    case 'approved': return live ? t('Published', 'Đã phát hành') : t('Approved', 'Đã duyệt');
    case 'rejected': return t('Rejected', 'Đã từ chối');
  }
}

export function buildStatusColor(status: Build['status']) {
  return status === 'approved'
    ? 'bg-light-secondary-container text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container'
    : status === 'in_review'
      ? 'bg-accent text-on-accent'
      : status === 'rejected' || status === 'changes_requested'
        ? 'bg-light-error-container text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container'
        : 'bg-light-surface-container text-light-on-surface dark:bg-dark-surface-container dark:text-dark-on-surface';
}

export function formatBuildBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1048576).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function displayModeLabel(mode: GameDisplayMode, t: Translate) {
  switch (mode) {
    case 'landscape': return t('Landscape (16:9)', 'Ngang (16:9 Landscape)');
    case 'portrait': return t('Portrait (9:16)', 'Dọc (9:16 Portrait)');
    case 'adaptive': return t('Adaptive (auto-rotate)', 'Tự động thích ứng');
  }
}
export const panel = 'rounded-lg bg-light-surface-container-lowest p-4 shadow-sm dark:bg-dark-surface-container-lowest md:p-6';
export const primary = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-light-primary px-4 py-2 text-label-md text-light-on-primary disabled:opacity-60 dark:bg-dark-primary dark:text-dark-on-primary';
export const secondary = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-light-secondary-container px-3 py-2 text-label-md text-light-on-secondary-container disabled:opacity-60 dark:bg-dark-secondary-container dark:text-dark-on-secondary-container';
export const field = 'block w-full min-w-0 rounded-md border border-light-outline/50 bg-transparent px-3 py-2 text-body-md dark:border-dark-outline/60';
export const muted = 'text-light-on-surface-variant dark:text-dark-on-surface-variant';

export class StudioRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function studioRequest<T>(path = '', method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/studio' + path, {
    method,
    cache: 'no-store',
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    throw new StudioRequestError(payload?.message ?? payload?.error ?? 'Studio request failed', response.status);
  }
  return payload;
}

/** Posts a multipart form through the /api rewrite, reporting upload progress from 0 to 1. */
export function studioUpload<T>(path: string, body: FormData, onProgress: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/studio' + path);
    request.responseType = 'json';
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onload = () => {
      const payload = request.response as (T & { message?: string; error?: string }) | null;
      if (request.status >= 200 && request.status < 300 && payload) resolve(payload);
      else reject(new StudioRequestError(payload?.message ?? payload?.error ?? 'Studio request failed', request.status));
    };
    request.onerror = () => reject(new StudioRequestError('Studio request failed', 0));
    request.onabort = () => reject(new StudioRequestError('Studio request cancelled', 0));
    request.send(body);
  });
}
