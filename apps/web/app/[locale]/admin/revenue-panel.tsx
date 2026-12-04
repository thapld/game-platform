'use client';

import { RefreshCw, Upload } from 'lucide-react';
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';

type RevenueImportRow = {
  id: string;
  filename: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  rowCount: number;
  totalGrossCents: number;
  errorMessage: string | null;
  createdAt: string;
  processedAt: string | null;
};

const panel = 'rounded-lg bg-light-surface-container-lowest p-gutter-md shadow-sm dark:bg-dark-surface-container-lowest sm:p-gutter-lg';
const primary = 'inline-flex items-center justify-center gap-2 rounded-md bg-light-primary px-4 py-2.5 text-label-lg text-light-on-primary shadow-sm dark:bg-dark-primary dark:text-dark-on-primary disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center gap-2 rounded-md bg-light-secondary-container px-4 py-2 text-label-md text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container disabled:opacity-50';
const field = 'block w-full min-w-0 rounded-md border border-light-outline/50 bg-transparent px-3 py-2 text-body-md dark:border-dark-outline/60';
const muted = 'text-light-on-surface-variant dark:text-dark-on-surface-variant';

export function RevenuePanel({ locale }: { locale: 'en' | 'vi' }) {
  const t = (en: string, vi: string) => (locale === 'vi' ? vi : en);
  const [imports, setImports] = useState<RevenueImportRow[]>([]);
  const [filename, setFilename] = useState('revenue-import.csv');
  const [csv, setCsv] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadImports = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const response = await fetch('/api/admin/revenue/imports', { cache: 'no-store', signal });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) {
        throw new Error(payload?.error ?? t('Could not load revenue imports.', 'Không thể tải danh sách nhập doanh thu.'));
      }
      if (!signal?.aborted) {
        setImports((payload as { imports: RevenueImportRow[] }).imports);
        setError('');
      }
    } catch (err) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : t('Could not load revenue imports.', 'Không thể tải danh sách nhập doanh thu.'));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    const controller = new AbortController();
    void loadImports(controller.signal);
    return () => controller.abort();
  }, [loadImports]);

  async function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setFilename(file.name);
    setCsv(await file.text());
  }

  async function submitCsv(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csv.trim()) {
      setError(t('Provide CSV content or select a CSV file.', 'Hãy nhập nội dung CSV hoặc chọn tệp CSV.'));
      return;
    }
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/revenue/import', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: filename.trim() || 'revenue-import.csv', csv }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) {
        throw new Error(payload?.error ?? t('CSV import failed.', 'Nhập CSV thất bại.'));
      }
      setNotice(t('Revenue CSV queued for allocation.', 'Đã đưa tệp CSV doanh thu vào hàng đợi phân bổ.'));
      setCsv('');
      await loadImports();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('CSV import failed.', 'Nhập CSV thất bại.'));
    } finally {
      setSubmitting(false);
    }
  }

  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' });
  const statusLabel = (status: RevenueImportRow['status']) => {
    switch (status) {
      case 'pending': return t('Pending', 'Đang chờ');
      case 'processing': return t('Processing', 'Đang xử lý');
      case 'completed': return t('Completed', 'Hoàn thành');
      case 'failed': return t('Failed', 'Thất bại');
    }
  };

  return (
    <section aria-labelledby="admin-revenue-title" className={`${panel} grid gap-5`}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="admin-revenue-title" className="font-headline text-headline-md">
            {t('Revenue CSV Import', 'Nhập CSV doanh thu')}
          </h2>
          <p className={`text-body-sm ${muted}`}>
            {t(
              'Import daily gross revenue (50% portal / 100% studio referral split).',
              'Nhập doanh thu gộp theo ngày (chia 50% cổng trò chơi / 100% giới thiệu studio).',
            )}
          </p>
        </div>
        <button type="button" className={secondary} disabled={loading} onClick={() => void loadImports()}>
          <RefreshCw size={15} aria-hidden className={loading ? 'animate-spin' : ''} />
          {t('Refresh', 'Làm mới')}
        </button>
      </header>

      {error && (
        <p role="alert" className="rounded-md bg-light-error-container p-3 text-body-sm text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-md bg-light-secondary-container p-3 text-body-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">
          {notice}
        </p>
      )}

      <form onSubmit={(e) => void submitCsv(e)} className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-label-md">
            {t('CSV file', 'Tệp CSV')}
            <input type="file" accept=".csv,text/csv" className={field} onChange={(e) => void onFileSelected(e)} disabled={submitting} />
          </label>
          <label className="grid gap-1 text-label-md">
            {t('Import filename', 'Tên tệp')}
            <input type="text" className={field} value={filename} maxLength={255} onChange={(e) => setFilename(e.target.value)} disabled={submitting} />
          </label>
        </div>

        <label className="grid gap-1 text-label-md">
          {t('CSV rows', 'Nội dung CSV')}
          <textarea
            rows={5}
            className={`${field} font-mono text-mono-sm`}
            placeholder={'date,gross_revenue_cents\n2026-12-04,10000'}
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
            disabled={submitting}
          />
        </label>
        <p className={`text-label-sm ${muted}`}>
          {t(
            'Accepted headers: "date,gross_revenue_cents" or "date,game_id,gross_revenue_cents".',
            'Tiêu đề hợp lệ: "date,gross_revenue_cents" hoặc "date,game_id,gross_revenue_cents".',
          )}
        </p>
        <div>
          <button type="submit" className={primary} disabled={submitting}>
            <Upload size={16} aria-hidden />
            {submitting ? t('Importing…', 'Đang nhập…') : t('Import CSV', 'Nhập CSV')}
          </button>
        </div>
      </form>

      <div className="grid gap-2.5">
        <h3 className="font-title text-title-md">{t('Recent imports', 'Lịch sử nhập gần đây')}</h3>
        {imports.length === 0 ? (
          <p className={`text-body-sm ${muted}`}>{t('No revenue imports yet.', 'Chưa có lượt nhập doanh thu nào.')}</p>
        ) : (
          <ul className="divide-y divide-light-outline/20 dark:divide-dark-outline/30 text-body-sm">
            {imports.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <strong className="block truncate font-medium">{item.filename}</strong>
                  <span className={`font-mono text-mono-sm ${muted}`}>
                    {item.rowCount} {t('rows', 'dòng')} · {currency.format(item.totalGrossCents / 100)}
                  </span>
                  {item.errorMessage && (
                    <span className="block text-label-sm text-light-error dark:text-dark-error">{item.errorMessage}</span>
                  )}
                </div>
                <span className="rounded-full bg-light-surface-container px-3 py-1 text-label-sm dark:bg-dark-surface-container">
                  {statusLabel(item.status)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
