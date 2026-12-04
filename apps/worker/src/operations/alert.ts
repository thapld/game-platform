import { createTransport } from 'nodemailer';

export function createSyntheticMailer() {
  const transport = createTransport({
    host: process.env.SMTP_HOST ?? '127.0.0.1',
    port: Number(process.env.SMTP_PORT ?? 1025),
    secure: process.env.SMTP_SECURE === 'true',
    requireTLS: process.env.SMTP_REQUIRE_TLS === 'true',
    auth: process.env.SMTP_USER && process.env.SMTP_PASSWORD
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
  });
  return async (failures: string[]) => {
    await transport.sendMail({
      from: process.env.SMTP_FROM ?? 'Kinetic Play <accounts@kinetic.local>',
      to: process.env.ALERT_EMAIL,
      subject: 'Kinetic Play synthetic check failed twice',
      text: failures.join('\n'),
    });
  };
}
