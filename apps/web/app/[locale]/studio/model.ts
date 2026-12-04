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
};
export type Build = {
  id: string; gameId: string; version: string; size: number;
  status: 'pending_upload' | 'uploaded' | 'checking' | 'ready_for_review' | 'in_review' | 'changes_requested' | 'approved' | 'rejected';
  checks: { id: string; passed: boolean; detail?: string }[];
  reviewNotes: string | null;
  studioTestedAt: string | null;
};
export type Dashboard = { studios: Studio[]; games: Game[]; builds: Build[]; categories: Category[]; maxBuildBytes: number; agreementVersion: string };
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
