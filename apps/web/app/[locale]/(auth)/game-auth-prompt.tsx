'use client';

import { useEffect, useRef } from 'react';
import { Link } from '../../../i18n/navigation';
import { authCopy } from './copy';
import { readPortalAccount } from './session';

export function GameAuthPrompt({ locale, open, close }: { locale: string; open: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const copy = authCopy(locale);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const refresh = () => {
      void readPortalAccount(controller.signal)
        .then((user) => { if (user && !controller.signal.aborted) close(); }).catch(() => undefined);
    };
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('gp-auth');
    channel?.addEventListener('message', refresh);
    window.addEventListener('focus', refresh);
    const modal = dialog.current;
    modal?.showModal();
    refresh();
    return () => {
      controller.abort();
      channel?.close();
      window.removeEventListener('focus', refresh);
      modal?.close();
    };
  }, [open, close]);

  return <dialog ref={dialog} aria-labelledby="game-login-title" onCancel={close}
    className="m-auto w-11/12 max-w-md rounded-lg bg-light-surface-container-lowest p-6 text-light-on-surface shadow-xl backdrop:bg-black/65 dark:bg-dark-surface-container dark:text-dark-on-surface">
    <h2 id="game-login-title" className="font-headline text-headline-md">{copy.prompt}</h2>
    <p className="mt-2 text-body-md">{copy.promptDescription}</p>
    <div className="mt-4 flex flex-wrap gap-3">
      <Link href="/login" target="_blank" rel="noopener noreferrer" className="rounded-md bg-light-primary px-4 py-2 text-label-lg text-white dark:bg-dark-primary dark:text-dark-on-primary">{copy.loginLink}</Link>
      <button type="button" onClick={close} className="rounded-md bg-light-surface-container-low px-4 py-2 text-label-lg dark:bg-dark-surface-container-high">{copy.cancel}</button>
    </div>
  </dialog>;
}
