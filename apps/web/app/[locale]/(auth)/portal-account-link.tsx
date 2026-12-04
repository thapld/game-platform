'use client';

import { CircleUserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from '../../../i18n/navigation';
import { authCopy } from './copy';
import { readPortalAccount, type PortalAccount } from './session';

export function PortalAccountLink({ locale }: { locale: string }) {
  const [account, setAccount] = useState<PortalAccount | null>(null);
  const copy = authCopy(locale);
  useEffect(() => {
    let current: AbortController | undefined;
    const refresh = () => {
      current?.abort();
      const controller = new AbortController();
      current = controller;
      void readPortalAccount(controller.signal).then((user) => {
        if (!controller.signal.aborted) setAccount(user);
      }).catch(() => undefined);
    };
    refresh();
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('gp-auth');
    channel?.addEventListener('message', refresh);
    window.addEventListener('gp-auth-refresh', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      current?.abort();
      channel?.close();
      window.removeEventListener('gp-auth-refresh', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  return <Link href={account ? '/account' : '/login'} aria-label={account ? copy.account : copy.loginLink}
    className="flex min-h-8 shrink-0 items-center gap-1.5 rounded-full bg-light-surface-container-lowest px-2.5 text-label-sm shadow-sm dark:bg-dark-surface-container lg:px-3">
    <CircleUserRound size={17} aria-hidden />
    <span className="hidden max-w-24 truncate sm:inline">{account?.name ?? copy.loginLink}</span>
  </Link>;
}
