'use client';

import { useState, type FormEvent } from 'react';
import { Link } from '../../../../../i18n/navigation';

export function GameReport({ slug, locale }: { slug: string; locale: string }) {
  const vi = locale === 'vi';
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'idle' | 'saving' | 'sent' | 'login' | 'error' | 'limited'>('idle');

  async function report(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const detail = new FormData(event.currentTarget).get('detail');
    setStatus('saving');
    try {
      const response = await fetch(`/api/catalog/games/${encodeURIComponent(slug)}/report`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ detail }),
      });
      setStatus(response.ok ? 'sent' : response.status === 401 ? 'login' : response.status === 429 ? 'limited' : 'error');
    } catch {
      setStatus('error');
    }
  }

  return (
    <div className="space-y-2 text-body-sm">
      {status === 'sent' ? <p role="status">{vi ? 'Đã gửi báo cáo.' : 'Report sent.'}</p> : <>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="underline">
          {vi ? 'Báo lỗi' : 'Report a problem'}
        </button>
        {open && <form onSubmit={(event) => void report(event)} className="grid gap-2">
          <label className="grid gap-1">{vi ? 'Mô tả lỗi' : 'Describe the problem'}
            <textarea name="detail" required maxLength={1000} rows={3} className="rounded-md border border-light-outline bg-transparent p-2" />
          </label>
          <button type="submit" disabled={status === 'saving'} className="justify-self-start rounded-md bg-light-secondary-container px-3 py-2 dark:bg-dark-secondary-container">
            {vi ? 'Gửi báo cáo' : 'Send report'}
          </button>
          {status === 'login' && <p role="alert"><Link className="underline" href="/login">{vi ? 'Đăng nhập để gửi báo cáo.' : 'Sign in to send a report.'}</Link></p>}
          {status === 'limited' && <p role="alert">{vi ? 'Bạn đã gửi quá nhiều báo cáo. Hãy thử lại sau.' : 'You’ve sent too many reports. Try again later.'}</p>}
          {status === 'error' && <p role="alert">{vi ? 'Không thể gửi báo cáo.' : 'Could not send the report.'}</p>}
        </form>}
      </>}
    </div>
  );
}
