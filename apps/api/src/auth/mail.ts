import { createTransport } from 'nodemailer';

export interface AuthMail {
  kind: 'verify' | 'reset';
  to: string;
  url: string;
  locale: 'vi' | 'en';
}

export type SendAuthMail = (mail: AuthMail) => Promise<void>;

export function smtpMail(): SendAuthMail {
  const transport = createTransport({
    host: process.env.SMTP_HOST ?? '127.0.0.1',
    port: Number(process.env.SMTP_PORT ?? '1025'),
    secure: process.env.SMTP_SECURE === 'true',
    requireTLS: process.env.SMTP_REQUIRE_TLS === 'true',
    auth: process.env.SMTP_USER && process.env.SMTP_PASSWORD
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
  });
  return async ({ kind, to, url, locale }) => {
    const vi = locale === 'vi';
    const subject = kind === 'verify' ? (vi ? 'Xác minh email' : 'Verify your email') : (vi ? 'Đặt lại mật khẩu' : 'Reset your password');
    await transport.sendMail({
      from: process.env.SMTP_FROM ?? 'Kinetic Play <accounts@kinetic.local>',
      to,
      subject,
      text: `${subject}\n\n${url}\n`,
    });
  };
}
