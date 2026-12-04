'use client';

import { useSearchParams } from 'next/navigation';
import { useRouter } from 'next/navigation';
import { catalogCopy, type Locale } from '../copy';

export function BrowseSort({ locale, sort }: { locale: Locale; sort: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const copy = catalogCopy(locale);
  return (
    <label className="flex shrink-0 items-center gap-2 text-label-md">
      <span className="hidden lg:inline">{copy.sort}:</span>
      <select aria-label={copy.sort} value={sort} className="rounded-md bg-light-surface-container-lowest px-3 py-2 text-body-md shadow-sm dark:bg-dark-surface-container"
        onChange={(event) => {
          const next = new URLSearchParams(params);
          next.set('sort', event.target.value);
          next.delete('page');
          router.push(`${locale === 'vi' ? '/vi' : ''}/browse?${next}`);
        }}>
        <option value="recommended">{copy.recommended}</option>
        <option value="popular">{copy.popular}</option>
        <option value="new">{copy.newest}</option>
      </select>
    </label>
  );
}
