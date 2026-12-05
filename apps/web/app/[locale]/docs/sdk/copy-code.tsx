'use client';

import { AlertCircle, Check, Copy } from 'lucide-react';
import { useState } from 'react';

export function CopyCode({
  code,
  dark = false,
  copyLabel,
  copiedLabel,
  failedLabel,
}: {
  code: string;
  dark?: boolean;
  copyLabel: string;
  copiedLabel: string;
  failedLabel: string;
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function handleCopy() {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(code);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  }

  const preClass = dark
    ? 'rounded-md bg-light-inverse-surface p-3 pr-24 font-mono text-mono-sm text-light-inverse-on-surface overflow-x-auto md:p-4 md:pr-28 dark:bg-dark-surface-container-highest dark:text-dark-on-surface'
    : 'rounded-md bg-light-surface-container-low p-3 pr-24 font-mono text-mono-sm text-light-on-surface overflow-x-auto md:pr-28 dark:bg-dark-surface-container dark:text-dark-on-surface';

  const buttonClass = dark
    ? 'absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-md bg-dark-surface-container px-2.5 py-1 text-label-sm text-light-inverse-on-surface hover:bg-dark-surface-container-high dark:bg-dark-surface-container-low'
    : 'absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-light-surface-container-high px-2 py-1 text-label-sm text-light-on-surface hover:bg-light-surface-container-highest dark:bg-dark-surface-container-high dark:text-dark-on-surface';

  return (
    <div className="relative">
      <button type="button" onClick={() => void handleCopy()} className={buttonClass}>
        {status === 'copied' ? <Check size={13} aria-hidden /> : status === 'failed' ? <AlertCircle size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
        <span>{status === 'copied' ? copiedLabel : status === 'failed' ? failedLabel : copyLabel}</span>
      </button>
      <pre className={preClass}><code>{code}</code></pre>
    </div>
  );
}
