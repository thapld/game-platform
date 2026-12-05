'use client';

import { ArrowLeft, CircleUserRound, Eye, EyeOff, Gamepad2, KeyRound, MailCheck, UserPlus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { Link } from '../../../i18n/navigation';
import { authCopy } from './copy';
import { postAuth, readPortalAccount, signalAuthChange, type PortalAccount } from './session';

type Mode = 'login' | 'register' | 'forgot-password' | 'reset-password' | 'account';
const field = 'w-full rounded-md bg-light-surface-container-low px-3.5 py-2.5 text-body-md dark:bg-dark-surface-container';
const submit = 'w-full rounded-md bg-light-primary px-5 py-2.5 text-label-lg text-white shadow-sm disabled:opacity-60 dark:bg-dark-primary dark:text-dark-on-primary lg:py-3';
const textLink = 'font-semibold text-light-primary hover:underline dark:text-dark-primary';

function AuthFrame({ locale, mode, children, footer }: { locale: string; mode: Mode; children: ReactNode; footer?: ReactNode }) {
  const copy = authCopy(locale);
  const query = useSearchParams();
  const other = locale === 'vi' ? 'en' : 'vi';
  const forgot = mode === 'forgot-password';
  const backHref = forgot ? '/login' : '/';
  const backLabel = forgot ? (locale === 'vi' ? 'Quay lại đăng nhập' : 'Back to sign in') : copy.back;
  const cardGap = mode === 'register' ? 'gap-4 lg:gap-5' : 'gap-5 lg:gap-6';
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 pb-4 pt-6 lg:justify-center lg:p-6">
      <div className="flex w-full max-w-md items-center justify-between lg:mb-6">
        <Link href={backHref} aria-label={backLabel} className="flex size-9 items-center justify-center gap-2 rounded-md bg-light-surface-container-lowest text-label-md shadow-sm dark:bg-dark-surface-container lg:size-auto lg:bg-transparent lg:shadow-none">
          <ArrowLeft size={17} aria-hidden /><span className="hidden lg:inline">{backLabel}</span>
        </Link>
        <div className="flex rounded-full bg-light-surface-container-lowest p-1 text-label-sm shadow-sm dark:bg-dark-surface-container">
          <span className="rounded-full bg-light-primary px-2.5 py-0.5 text-white dark:bg-dark-primary dark:text-dark-on-primary lg:py-1">{locale.toUpperCase()}</span>
          <Link href={{ pathname: `/${mode}`, query: Object.fromEntries(query) }} locale={other} hrefLang={other} className="px-2.5 py-0.5 lg:py-1" aria-label={other === 'vi' ? 'Tiếng Việt' : 'English'}>{other.toUpperCase()}</Link>
        </div>
      </div>
      <main className={`my-auto flex w-full max-w-md flex-col ${cardGap} rounded-lg bg-light-surface-container-lowest p-5 shadow-md dark:bg-dark-surface-container-lowest lg:my-0 lg:p-8`}>
        {children}
        {footer && <div className="hidden text-center text-body-sm lg:block">{footer}</div>}
      </main>
      {footer && <div className="pb-2 text-center text-body-sm lg:hidden">{footer}</div>}
    </div>
  );
}

export function AuthScreen({ locale, mode, brand }: { locale: string; mode: Mode; brand: string }) {
  const copy = authCopy(locale);
  const params = useSearchParams();
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [providers, setProviders] = useState<{ google?: boolean }>({});
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [confirmDeletion, setConfirmDeletion] = useState(false);
  const [account, setAccount] = useState<PortalAccount | null>();
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  const router = useRouter();
  const prefix = locale === 'vi' ? '/vi' : '';
  const login = mode === 'login';
  const register = mode === 'register';
  const forgot = mode === 'forgot-password';
  const reset = mode === 'reset-password';
  const accountPage = mode === 'account';
  const vi = locale === 'vi';
  const token = params.get('token');
  const newSession = params.get('auth') === '1';

  useEffect(() => {
    const controller = new AbortController();
    if (login || register) {
      void fetch('/api/player-auth/providers', { signal: controller.signal, cache: 'no-store' })
        .then((response) => response.ok ? response.json() : {}).then(setProviders).catch(() => undefined);
    }
    if (accountPage) {
      void readPortalAccount(controller.signal).then((user) => {
        setAccount(user);
        if (newSession && user) signalAuthChange();
      }).catch(() => { if (!controller.signal.aborted) setAccount(null); });
    }
    return () => controller.abort();
  }, [login, register, accountPage, newSession]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    const input = new FormData(event.currentTarget);
    const email = String(input.get('email') ?? '');
    const password = String(input.get('password') ?? '');
    try {
      if (login) {
        const result = await postAuth('sign-in/email', { email, password });
        if (!result.ok) {
          setError(result.status === 429 ? copy.rateLimited : result.code === 'EMAIL_NOT_VERIFIED' ? copy.verifyNotice : copy.failedLogin);
          return;
        }
        signalAuthChange();
        router.push(`${prefix}/account`);
      } else if (register) {
        const result = await postAuth('sign-up/email', { email, password, name: String(input.get('name') ?? ''), ageConfirmed, callbackURL: `${prefix}/login?verified=1` });
        if (result.ok) setNotice(copy.verifyNotice);
        else setError(result.status === 429 ? copy.rateLimited : copy.error);
      } else if (forgot) {
        const result = await postAuth('request-password-reset', { email, redirectTo: `${prefix}/reset-password` });
        if (result.ok) setNotice(copy.resetNotice);
        else setError(result.status === 429 ? copy.rateLimited : copy.error);
      } else if (reset && token) {
        const result = await postAuth('reset-password', { token, newPassword: password });
        if (result.ok) {
          signalAuthChange();
          router.replace(`${prefix}/login?reset=1`);
        } else setError(copy.invalidReset);
      }
    } catch {
      setError(copy.error);
    } finally {
      setBusy(false);
    }
  }

  async function social() {
    if (!providers.google) {
      setError(copy.oauthUnavailable);
      return;
    }
    if (busy || (register && !ageConfirmed)) return;
    setBusy(true);
    setError('');
    try {
      const result = await postAuth('sign-in/social', {
        provider: 'google',
        ...(register && { requestSignUp: true, additionalData: { ageConfirmed } }), callbackURL: `${prefix}/account?auth=1`, errorCallbackURL: `${prefix}/login?error=oauth`, disableRedirect: true,
      });
      if (!result.ok || typeof result.data.url !== 'string') throw new Error('Could not start OAuth');
      const url = new URL(result.data.url);
      if (url.protocol !== 'https:' || url.hostname !== 'accounts.google.com') throw new Error('Unexpected OAuth provider URL');
      location.assign(url.href);
    } catch {
      setError(copy.error);
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      if (!(await postAuth('sign-out', {})).ok) throw new Error('Could not sign out');
      signalAuthChange();
      router.replace(`${prefix}/login`);
    } catch {
      setError(copy.error);
    } finally {
      setBusy(false);
    }
  }

  async function deleteAccount() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/player-auth/delete', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }),
      });
      if (!response.ok) throw new Error('Could not delete account');
      await postAuth('sign-out', {}).catch(() => undefined);
      signalAuthChange();
      router.replace(`${prefix}/login`);
    } catch {
      setError(copy.error);
    } finally {
      setBusy(false);
    }
  }

  const formAction = login ? '/api/auth/sign-in/email'
    : register ? '/api/auth/sign-up/email'
    : forgot ? '/api/auth/request-password-reset'
    : '/api/auth/reset-password';
  const title = login ? `${copy.title} ${brand}`
    : register ? (vi ? 'Tạo tài khoản mới' : 'Create your account')
    : forgot ? (vi ? 'Khôi phục mật khẩu' : 'Reset your password')
    : reset ? copy.resetTitle
    : copy.account;
  const subtitle = login ? { mobile: copy.shortSubtitle, desktop: copy.subtitle }
    : register ? {
      mobile: vi ? 'Lưu điểm cao và huy hiệu trên mọi thiết bị.' : 'Save high scores and badges everywhere.',
      desktop: vi ? `Tham gia cộng đồng ${brand} để lưu điểm cao và huy hiệu.` : `Join ${brand} to save high scores and unlock achievements.`,
    }
    : forgot ? {
      mobile: vi ? 'Nhập email để nhận liên kết đặt lại mật khẩu.' : 'Enter your email to receive a reset link.',
      desktop: vi ? 'Nhập email đã đăng ký, chúng tôi sẽ gửi liên kết đặt lại mật khẩu.' : 'Enter your registered email and we will send a password reset link.',
    }
    : undefined;
  const status = notice || (params.has('verified') ? copy.verified : params.has('reset') ? copy.resetSuccess : '');
  const footer = login ? <>{copy.noAccount} <Link href="/register" className={textLink}><span className="lg:hidden">{copy.registerShort}</span><span className="hidden lg:inline">{copy.registerLong}</span></Link></>
    : register ? <>{copy.existingAccount} <Link href="/login" className={textLink}>{copy.loginLink}</Link></> : undefined;
  return (
    <AuthFrame locale={locale} mode={mode} footer={footer}>
      <div className="flex flex-col items-center gap-2 text-center">
        <span className={`grid size-11 place-items-center rounded-md shadow-sm lg:size-12 ${forgot ? 'bg-light-secondary-container text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container' : 'bg-light-primary text-white dark:bg-dark-primary dark:text-dark-on-primary'}`}>
          {register ? <UserPlus size={21} aria-hidden /> : forgot ? <KeyRound size={21} aria-hidden /> : <Gamepad2 size={21} aria-hidden />}
        </span>
        <h1 className="font-headline text-headline-md lg:text-headline-lg">{title}</h1>
        {subtitle && <p className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant lg:text-body-md"><span className="lg:hidden">{subtitle.mobile}</span><span className="hidden lg:inline">{subtitle.desktop}</span></p>}
      </div>
      {login && <>
        <button type="button" disabled={busy} onClick={() => void social()}
          className="flex items-center justify-center gap-2 rounded-md bg-light-surface-container-low py-2.5 text-label-md dark:bg-dark-surface-container">
          <CircleUserRound size={16} aria-hidden /> Google
        </button>
        <div className="hidden items-center gap-3 text-label-sm lg:flex"><span className="h-px flex-1 bg-light-outline-variant" />{copy.emailDivider}<span className="h-px flex-1 bg-light-outline-variant" /></div>
      </>}
      {!forgot && status && <p role="status" className="rounded-md bg-light-secondary-container p-3 text-body-sm dark:bg-dark-secondary-container">{status}</p>}
      {(error || params.has('error') || (reset && !token)) && <p role="alert" className="text-body-sm text-light-error dark:text-dark-error">{error || (reset ? copy.invalidReset : copy.error)}</p>}
      {accountPage ? (
        account === undefined ? <p role="status">{copy.loading}</p> : account ? (
          <div className="flex flex-col gap-4 text-center">
            <strong>{account.name}</strong><span>{account.email}</span>
            <Link href="/profile" className={textLink}>{locale === 'vi' ? 'Hồ sơ & Thành tích' : 'Profile & Achievements'}</Link>
            <a href="/api/player-auth/export" className={textLink}>{vi ? 'Xuất dữ liệu JSON' : 'Export JSON data'}</a>
            <button type="button" className={submit} disabled={busy} onClick={() => void signOut()}>{copy.signOut}</button>
            {confirmDeletion ? (
              <div className="grid gap-2 rounded-md bg-light-surface-container-low p-3 dark:bg-dark-surface-container">
                <p>{vi ? 'Bạn sẽ bị đăng xuất ngay. Tài khoản sẽ bị xóa vĩnh viễn sau 30 ngày.' : 'You will be signed out immediately. Your account will be permanently deleted after 30 days.'}</p>
                <button type="button" disabled={busy} className="text-light-error dark:text-dark-error" onClick={() => void deleteAccount()}>
                  {vi ? 'Xác nhận xóa tài khoản' : 'Confirm account deletion'}
                </button>
                <button type="button" disabled={busy} className={textLink} onClick={() => setConfirmDeletion(false)}>{copy.cancel}</button>
              </div>
            ) : (
              <button type="button" disabled={busy} className="text-light-error dark:text-dark-error" onClick={() => setConfirmDeletion(true)}>
                {vi ? 'Xóa tài khoản' : 'Delete account'}
              </button>
            )}
          </div>
        ) : <p className="text-center"><Link className={textLink} href="/login">{copy.signInRequired}</Link></p>
      ) : (
        <form method="post" action={formAction} onSubmit={(event) => void onSubmit(event)} className={`flex flex-col ${register ? 'gap-3 lg:gap-4' : 'gap-3.5 lg:gap-4'}`}>
          {register && <label className="grid gap-1 text-label-md lg:gap-1.5">{copy.displayName}<input name="name" autoComplete="nickname" maxLength={64} required placeholder="MinhKhoaVN" className={field} /></label>}
          {!reset && <label className="grid gap-1 text-label-md lg:gap-1.5">{copy.email}<input type="email" name="email" autoComplete="email" required placeholder="minhkhoa@kineticplay.gg" className={field} /></label>}
          {!forgot && <div className="grid gap-1 lg:gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="auth-password" className="text-label-md">{copy.password}</label>
              {login && <Link href="/forgot-password" className={`${textLink} text-label-sm`}>{copy.forgot}</Link>}
              {(register || reset) && <span className="text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">{vi ? 'Tối thiểu 12 ký tự' : 'Min. 12 characters'}</span>}
            </div>
            <div className="relative">
              <input id="auth-password" name="password" type={showPassword ? 'text' : 'password'} required minLength={login ? undefined : 12} maxLength={128}
                autoComplete={login ? 'current-password' : 'new-password'} placeholder="••••••••" className={`${field} pr-10`} />
              <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? copy.hide : copy.reveal} className="absolute inset-y-0 right-1 grid w-9 place-items-center">
                {showPassword ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
              </button>
            </div>
          </div>}
          {register && (
            <label className="flex cursor-pointer items-start gap-2.5 pt-1 text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <input type="checkbox" name="ageConfirmed" value="true" required checked={ageConfirmed}
                onChange={(event) => setAgeConfirmed(event.currentTarget.checked)} className="mt-0.5 rounded-sm border-light-outline text-light-primary focus:ring-light-primary" />
              <span>{copy.ageConfirmation}</span>
            </label>
          )}
          <button type="submit" className={submit} disabled={!hydrated || busy || (reset && !token)}>{login ? copy.login : register ? copy.registerSubmit : forgot ? copy.send : copy.reset}</button>
          {register && providers.google && (
            <>
              <div className="flex items-center gap-3 text-label-sm">
                <span className="h-px flex-1 bg-light-outline-variant" />
                <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">{copy.emailDivider}</span>
                <span className="h-px flex-1 bg-light-outline-variant" />
              </div>
              <button type="button" disabled={!hydrated || !ageConfirmed || busy} onClick={() => void social()}
                className="flex items-center justify-center gap-2 rounded-md bg-light-surface-container-low py-2.5 text-label-md hover:bg-light-surface-container-high disabled:opacity-60 dark:bg-dark-surface-container">
                <CircleUserRound size={16} aria-hidden /> {copy.googleSignUp}
              </button>
            </>
          )}
        </form>
      )}
      {forgot && status && (
        <div role="status" className="flex items-center gap-3 rounded-md bg-light-secondary-container p-3.5 text-body-sm text-light-on-secondary-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container">
          <MailCheck size={18} className="shrink-0" aria-hidden />
          <span>{status}</span>
        </div>
      )}
      {(accountPage || register) && (
        <nav aria-label={vi ? 'Thông tin pháp lý' : 'Legal information'} className="flex flex-wrap justify-center gap-3 text-body-sm text-light-on-surface-variant underline dark:text-dark-on-surface-variant">
          <Link href="/terms">{vi ? 'Điều khoản' : 'Terms'}</Link>
          <Link href="/privacy">{vi ? 'Quyền riêng tư' : 'Privacy'}</Link>
          <Link href="/cookies">{vi ? 'Cookie' : 'Cookies'}</Link>
        </nav>
      )}
    </AuthFrame>
  );
}
