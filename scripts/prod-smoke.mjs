import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const releaseRun = process.argv[2] === '--release';
const performanceRun = process.argv[2] === '--perf';
const directory = await mkdtemp(join(tmpdir(), 'gp-prod-smoke-'));
const port = Number(process.env.GP_SMOKE_PORT ?? 2443);
const project = 'gp-smoke-' + randomBytes(4).toString('hex');
const origin = `https://play.local.test:${port}`;
const gamePattern = `https://g-{gameId}.games.local.test:${port}`;
const web = 'gp-t6-web:smoke';
const server = 'gp-t6-server:smoke';
const envFile = join(directory, releaseRun ? '.env.production' : 'stack.env');
const override = join(directory, 'compose.yml');
const command = ['compose', '--project-name', project, '--env-file', envFile,
  '-f', 'infra/docker-compose.prod.yml', '-f', override];

function run(executable, args, { capture = false, env = process.env, tolerate = false } = {}) {
  const result = spawnSync(executable, args, {
    env, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8',
  });
  if (!tolerate && (result.error || result.status !== 0)) {
    throw new Error(`${executable} ${args[0] ?? ''} failed (${result.status ?? result.error?.code ?? result.signal})`);
  }
  return capture ? result.stdout?.trim() : result.status;
}
const compose = (args, options) => run('docker', [...command, ...args], options);
const randomSecret = () => randomBytes(24).toString('hex');
const adminEmail = 'qa-smoke@example.test';
const adminPassword = randomSecret();
const postgresPassword = randomSecret();
let configured = false;

try {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Set GP_SMOKE_PORT to a loopback port between 1024 and 65535');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { format: 'pem', type: 'pkcs8' }, publicKeyEncoding: { format: 'pem', type: 'spki' } });
  run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=play.local.test', '-addext', 'subjectAltName=DNS:play.local.test,DNS:*.games.local.test',
    '-keyout', join(directory, 'origin-key.pem'), '-out', join(directory, 'origin.pem')], { capture: true });

  const subnet = `172.29.${randomBytes(1)[0]}`;
  const values = {
    GP_ENV_FILE: envFile, GP_TLS_DIR: directory, GP_WEB_IMAGE: web, GP_SERVER_IMAGE: server,
    GP_SUBNET: subnet + '.0/24', GP_DYNAMIC_SUBNET: subnet + '.128/25', CADDY_ADDRESS: subnet + '.2', CADDY_PORT: port, CADDY_BIND: '127.0.0.1',
    PORTAL_HOST: 'play.local.test', GAME_DOMAIN: 'games.local.test', CADDY_ALLOWED_IPS: 'private_ranges',
    CADDY_TRUSTED_PROXIES: '127.0.0.1/32',
    PORTAL_ORIGIN: origin, GAME_ORIGIN_PATTERN: gamePattern, CATALOG_AD_PROVIDER: 'mock',
    GAME_JWT_PRIVATE_KEY: privateKey.trim().replaceAll('\n', '\\n'), BETTER_AUTH_SECRET: randomSecret(),
    GAME_PREVIEW_SECRET: randomSecret(), POSTGRES_PASSWORD: postgresPassword,
    DATABASE_URL: `postgres://gp:${postgresPassword}@postgres:5432/game_platform`,
    REDIS_URL: 'redis://redis:6379', S3_ENDPOINT: 'http://rustfs:9000', S3_REGION: 'us-east-1',
    S3_BUCKET: 'gp-smoke-builds', S3_ACCESS_KEY_ID: 'gp_smoke', S3_SECRET_ACCESS_KEY: randomSecret(),
    SMTP_HOST: 'mailpit', SMTP_PORT: 1025, ALERT_EMAIL: 'alert@example.test',
  };
  await writeFile(envFile, Object.entries(values).map(([key, value]) => `${key}='${value}'`).join('\n') + '\n', { mode: 0o600 });
  await writeFile(override, `services:
  mailpit:
    image: axllent/mailpit:v1.27
    networks: [backend]
    ports: ["127.0.0.1::8025"]
  caddy:
    networks:
      backend:
        aliases: [play.local.test, g-sample.games.local.test]
  worker:
    environment:
      NODE_EXTRA_CA_CERTS: /run/gp-tls/origin.pem
    volumes: ["${directory}/origin.pem:/run/gp-tls/origin.pem:ro"]
`);
  configured = true;
  run('docker', ['build', '-f', 'apps/web/Dockerfile', '-t', web,
    '--build-arg', `PORTAL_ORIGIN=${origin}`, '--build-arg', `GAME_ORIGIN_PATTERN=${gamePattern}`, '.']);
  run('docker', ['build', '-f', 'Dockerfile.server', '-t', server, '.']);
  if (releaseRun) {
    const initial = '1'.repeat(40);
    const failed = '2'.repeat(40);
    const replacement = '3'.repeat(40);
    const deployEnv = { ...process.env, GP_DEPLOY_MODE: 'local', GP_DEPLOY_ROOT: directory, GP_DEPLOY_PROJECT: project,
      GP_DEPLOY_ORIGIN: origin, GP_DEPLOY_CERT: join(directory, 'origin.pem'), GP_DEPLOY_OVERRIDE: override };
    const proxy = await readFile('infra/Caddyfile', 'utf8');
    for (const sha of [initial, failed, replacement]) {
      const release = join(directory, 'releases', sha);
      await mkdir(release, { recursive: true });
      await copyFile('infra/docker-compose.prod.yml', join(release, 'docker-compose.prod.yml'));
      await writeFile(join(release, 'Caddyfile'), sha === failed ? proxy.replace(
        'respond @blocked 403', 'respond @blocked 403\n\t\trespond /api/health 503') : proxy);
      run('docker', ['tag', web, `gp-release-web:sha-${sha}`]);
      run('docker', ['tag', server, `gp-release-server:sha-${sha}`]);
    }
    compose(['up', '-d', 'mailpit']);
    run('bash', ['infra/deploy.sh', initial], { env: deployEnv });
    const failedStatus = run('bash', ['infra/deploy.sh', failed], { env: deployEnv, tolerate: true });
    const releaseState = async () => (await readFile(join(directory, 'release-state'), 'utf8')).trim();
    if (failedStatus !== 1 || await releaseState() !== initial) {
      throw new Error('Release smoke failed to retain the first release');
    }
    console.log('Release smoke verified first deployment and automatic rollback');
    run('bash', ['infra/deploy.sh', replacement], { env: deployEnv });
    if (await releaseState() !== `${replacement}\n${initial}`) throw new Error('Release smoke did not activate the replacement');
    run('bash', ['infra/deploy.sh', '--rollback', replacement], { env: deployEnv });
    if (await releaseState() !== `${initial}\n${replacement}`) throw new Error('Release smoke did not restore the original release');
    console.log('Release smoke verified explicit rollback after a successful health check');
  } else {
    compose(['up', '-d', '--wait', '--wait-timeout', '150']);
    compose(['exec', '-T', 'api', './node_modules/.bin/tsx', 'src/catalog/seed.ts']);
    compose(['exec', '-T', 'game-edge', './node_modules/.bin/tsx', 'src/seed.ts']);
  }
  if (!performanceRun) compose(['exec', '-T', '-e', `GP_SMOKE_ADMIN_EMAIL=${adminEmail}`, '-e', `GP_SMOKE_ADMIN_PASSWORD=${adminPassword}`,
    'api', './node_modules/.bin/tsx', '-e', `
      import { randomUUID } from 'node:crypto';
      import { hashPassword } from 'better-auth/crypto';
      import { connectDatabase, databaseUrl } from '@gp/db';
      import { users, accounts } from '@gp/db/auth';
      void (async () => {
        const id = randomUUID();
        const { db, close } = connectDatabase(databaseUrl());
        try {
          await db.transaction(async (tx) => {
            await tx.insert(users).values({ id, email: process.env.GP_SMOKE_ADMIN_EMAIL, username: 'smoke-qa',
              name: 'Smoke QA', emailVerified: true, role: 'qa' });
            await tx.insert(accounts).values({ id: randomUUID(), userId: id, accountId: id, providerId: 'credential',
              password: await hashPassword(process.env.GP_SMOKE_ADMIN_PASSWORD) });
          });
        } finally { await close(); }
      })();
    `]);
  const mailpit = compose(['port', 'mailpit', '8025'], { capture: true });
  run('pnpm', ['--filter', '@gp/e2e', 'exec', 'playwright', 'test', '--config=playwright.prod.config.ts',
    ...(performanceRun ? process.argv.slice(3) : [])], {
    env: { ...process.env, GP_SMOKE_PERF: performanceRun ? '1' : '0', GP_SMOKE_ORIGIN: origin, GP_SMOKE_MAILPIT: `http://${mailpit}`,
      GP_SMOKE_ADMIN_EMAIL: adminEmail, GP_SMOKE_ADMIN_PASSWORD: adminPassword },
  });
} catch (error) {
  console.error(error.message);
  if (configured) {
    compose(['ps', '-a'], { tolerate: true });
    compose(['logs', '--tail', '25', 'migrate', 'api', 'web', 'worker', 'game-edge', 'caddy'], { tolerate: true });
  }
  process.exitCode = 1;
} finally {
  if (configured) compose(['down', '--volumes'], { tolerate: true });
  await rm(directory, { recursive: true, force: true });
}
