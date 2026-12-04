'use client';

import { useEffect, useRef } from 'react';

export type AccountLinkAnswer = 'yes' | 'no';

export function AccountLinkPrompt({ title, open, respond, copy }: {
  title: string;
  open: boolean;
  respond: (answer: AccountLinkAnswer) => void;
  copy: { linkTitle: string; linkDescription: string; linkYes: string; linkNo: string };
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const modal = dialog.current;
    if (open && modal && !modal.open) modal.showModal();
    if (!open && modal?.open) modal.close();
  }, [open]);

  return <dialog ref={dialog} aria-labelledby="game-link-title" data-testid="account-link-prompt"
    onCancel={(event) => { event.preventDefault(); respond('no'); }}
    className="m-auto w-11/12 max-w-md rounded-lg bg-light-surface-container-lowest p-6 text-light-on-surface shadow-xl backdrop:bg-black/65 dark:bg-dark-surface-container dark:text-dark-on-surface">
    <h2 id="game-link-title" className="font-headline text-headline-md">{copy.linkTitle}</h2>
    <p className="mt-2 text-body-md"><strong>{title}</strong> {copy.linkDescription}</p>
    <div className="mt-4 flex flex-wrap gap-3">
      <button type="button" onClick={() => respond('yes')} className="rounded-md bg-light-primary px-4 py-2 text-label-lg text-white dark:bg-dark-primary dark:text-dark-on-primary">{copy.linkYes}</button>
      <button type="button" onClick={() => respond('no')} className="rounded-md bg-light-surface-container-low px-4 py-2 text-label-lg dark:bg-dark-surface-container-high">{copy.linkNo}</button>
    </div>
  </dialog>;
}
