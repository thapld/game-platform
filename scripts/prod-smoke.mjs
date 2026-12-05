/* global console */
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const releaseRun = process.argv[2] === '--release';
const performanceRun = process.argv[2] === '--perf';
const directory = await mkdtemp(join(tmpdir(), 'gp-prod-smoke-'));
const tlsDir = join(directory, 'certs');
const portalCert = join(tlsDir, 'portal.pem');
const portalKey = join(tlsDir, 'portal-key.pem');
const gameCert = join(tlsDir, 'game.pem');
const gameKey = join(tlsDir, 'game-key.pem');
const caBundle = join(directory, 'smoke-ca-bundle.pem');
const port = Number(process.env.GP_SMOKE_PORT ?? 2443);
const project = 'gp-smoke-' + randomBytes(4).toString('hex');
const portalHost = 'play.local.test';
const gameDomain = 'games.local.test';
const gameHost = performanceRun ? `g-sample.${gameDomain}` : `g-production-smoke.${gameDomain}`;
const origin = `https://${portalHost}:${port}`;
const gamePattern = `https://g-{gameId}.${gameDomain}:${port}`;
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

function generateSelfSignedCert(commonName, san, keyOut, certOut) {
  run('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-days', '1', '-subj', `/CN=${commonName}`, '-addext', `subjectAltName=${san}`,
    '-keyout', keyOut, '-out', certOut], { capture: true });
}

async function generateExpiredCert(workDir, commonName, san, keyOut, certOut) {
  const indexFile = join(workDir, 'index.txt');
  const serialFile = join(workDir, 'serial');
  const configFile = join(workDir, 'ca.cnf');
  const csrFile = join(workDir, 'expired.csr');
  await writeFile(indexFile, '');
  await writeFile(serialFile, '01\n');
  await writeFile(configFile, `[ca]
default_ca = ca_default
[ca_default]
dir = ${workDir}
database = ${indexFile}
serial = ${serialFile}
new_certs_dir = ${workDir}
default_md = sha256
policy = policy_any
x509_extensions = v3_ext
[policy_any]
commonName = supplied
[v3_ext]
subjectAltName = ${san}
`);
  run('openssl', ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-subj', `/CN=${commonName}`, '-keyout', keyOut, '-out', csrFile], { capture: true });
  run('openssl', ['ca', '-config', configFile, '-selfsign', '-batch', '-notext',
    '-keyfile', keyOut, '-in', csrFile, '-out', certOut,
    '-startdate', '20200101000000Z', '-enddate', '20200102000000Z'], { capture: true });
}

async function verifyBootstrapValidation(envPath) {
  const checkDir = join(directory, 'bootstrap-check');
  await mkdir(checkDir, { recursive: true, mode: 0o700 });
  const sshKeyBase = join(checkDir, 'deploy_ed25519');
  run('ssh-keygen', ['-t', 'ed25519', '-N', '', '-q', '-f', sshKeyBase]);
  const sshPub = `${sshKeyBase}.pub`;

  run('bash', ['infra/bootstrap-vps.sh', '--validate-only', envPath, portalCert, portalKey, gameCert, gameKey, sshPub]);

  const expectRejected = (label, args) => {
    const status = run('bash', ['infra/bootstrap-vps.sh', '--validate-only', ...args], { tolerate: true });
    if (status === 0) throw new Error(`bootstrap-vps.sh unexpectedly accepted ${label}`);
  };
  expectRejected('swapped portal/game certs', [envPath, gameCert, gameKey, portalCert, portalKey, sshPub]);
  expectRejected('mismatched portal key', [envPath, portalCert, gameKey, gameCert, gameKey, sshPub]);
  expectRejected('mismatched game key', [envPath, portalCert, portalKey, gameCert, portalKey, sshPub]);

  const nonWildcardCert = join(checkDir, 'single-game.pem');
  const nonWildcardKey = join(checkDir, 'single-game-key.pem');
  generateSelfSignedCert(gameHost, `DNS:${gameHost}`, nonWildcardKey, nonWildcardCert);
  expectRejected('non-wildcard game cert', [envPath, portalCert, portalKey, nonWildcardCert, nonWildcardKey, sshPub]);

  const expiredCert = join(checkDir, 'expired-portal.pem');
  const expiredKey = join(checkDir, 'expired-portal-key.pem');
  await generateExpiredCert(checkDir, portalHost, `DNS:${portalHost}`, expiredKey, expiredCert);
  expectRejected('expired portal cert', [envPath, expiredCert, expiredKey, gameCert, gameKey, sshPub]);
  console.log('Verified bootstrap-vps.sh per-host TLS validation (positive and negative cases)');
}

function verifyProdComposeSecurityOpt(envPath) {
  const raw = run('docker', ['compose', '--env-file', envPath, '-f', 'infra/docker-compose.prod.yml', 'config', '--format', 'json'], { capture: true });
  const rendered = JSON.parse(raw);
  const services = rendered?.services ?? {};
  const postgres = services.postgres;
  if (!postgres) throw new Error('Rendered infra/docker-compose.prod.yml is missing services.postgres');
  if (postgres.image !== 'postgres:16-alpine') {
    throw new Error(`Expected postgres image postgres:16-alpine, got ${String(postgres.image)}`);
  }
  const pgSec = postgres.security_opt;
  if (!Array.isArray(pgSec) || pgSec.length !== 1 || pgSec[0] !== 'seccomp:unconfined') {
    throw new Error(`Expected postgres security_opt to be ["seccomp:unconfined"], got ${JSON.stringify(pgSec)}`);
  }
  const pgHealthTest = postgres.healthcheck?.test;
  if (!Array.isArray(pgHealthTest) || !pgHealthTest.some((part) => typeof part === 'string' && part.includes('pg_isready'))) {
    throw new Error(`Expected postgres healthcheck.test to reference pg_isready, got ${JSON.stringify(pgHealthTest)}`);
  }
  const expectedOthers = ['redis', 'rustfs', 'migrate', 'api', 'web', 'worker', 'game-edge', 'caddy'];
  for (const name of expectedOthers) {
    if (!services[name]) throw new Error(`Rendered infra/docker-compose.prod.yml is missing services.${name}`);
  }
  for (const [name, svc] of Object.entries(services)) {
    if (name === 'postgres') continue;
    const sec = svc?.security_opt;
    if (sec !== undefined && (!Array.isArray(sec) || sec.length > 0)) {
      throw new Error(`Expected services.${name} to have no security_opt, got ${JSON.stringify(sec)}`);
    }
  }
  console.log('Verified infra/docker-compose.prod.yml scopes security_opt ["seccomp:unconfined"] to postgres only');
}

async function verifyNoProdFixtureSeeding(envPath) {
  const raw = run('docker', ['compose', '--env-file', envPath, '-f', 'infra/docker-compose.prod.yml', 'config', '--format', 'json'], { capture: true });
  const rendered = JSON.parse(raw);
  const services = rendered?.services ?? {};
  const migrateCommand = services.migrate?.command;
  if (!Array.isArray(migrateCommand) || migrateCommand.length !== 2
    || !String(migrateCommand[0]).endsWith('drizzle-kit') || migrateCommand[1] !== 'migrate') {
    throw new Error(`Expected services.migrate.command to run drizzle-kit migrate only, got ${JSON.stringify(migrateCommand)}`);
  }
  for (const [name, svc] of Object.entries(services)) {
    const env = svc?.environment ?? {};
    if (Object.prototype.hasOwnProperty.call(env, 'GP_SEED_FIXTURES')) {
      throw new Error(`Expected services.${name} not to set GP_SEED_FIXTURES`);
    }
  }
  const deployScript = await readFile('infra/deploy.sh', 'utf8');
  if (!deployScript.includes('src/catalog/bootstrap-categories.ts') || !deployScript.includes('src/ensure-bucket.ts')) {
    throw new Error('Expected infra/deploy.sh to invoke bootstrap-categories.ts and ensure-bucket.ts');
  }
  if (deployScript.includes('src/catalog/seed.ts') || deployScript.includes('src/seed.ts')) {
    throw new Error('Expected infra/deploy.sh not to invoke seed.ts');
  }
  console.log('Verified production compose config and infra/deploy.sh do not seed demo fixtures');
}

function verifyLiveProdContainerNoFixtures() {
  const apiSeedStatus = compose(['exec', '-T', 'api', './node_modules/.bin/tsx', 'src/catalog/seed.ts'], { tolerate: true });
  if (apiSeedStatus === 0) {
    throw new Error('Expected production api container to refuse src/catalog/seed.ts by default');
  }
  const edgeSeedStatus = compose(['exec', '-T', 'game-edge', './node_modules/.bin/tsx', 'src/seed.ts'], { tolerate: true });
  if (edgeSeedStatus === 0) {
    throw new Error('Expected production game-edge container to refuse src/seed.ts by default');
  }
  const dbCountsRaw = compose(['exec', '-T', 'api', './node_modules/.bin/tsx', '-e', `
    import { count } from 'drizzle-orm';
    import { connectDatabase, databaseUrl } from '@gp/db';
    import { categories, games } from '@gp/db/catalog';
    import { studios } from '@gp/db/studio';
    void (async () => {
      const { db, close } = connectDatabase(databaseUrl());
      try {
        const [[gameRow], [studioRow], [categoryRow]] = await Promise.all([
          db.select({ n: count() }).from(games),
          db.select({ n: count() }).from(studios),
          db.select({ n: count() }).from(categories),
        ]);
        console.log(JSON.stringify({ games: Number(gameRow.n), studios: Number(studioRow.n), categories: Number(categoryRow.n) }));
      } finally { await close(); }
    })();
  `], { capture: true });
  const dbCounts = JSON.parse(dbCountsRaw.split('\n').at(-1));
  if (dbCounts.games !== 0 || dbCounts.studios !== 0 || dbCounts.categories !== 7) {
    throw new Error(`Expected 0 games, 0 studios, 7 categories in production DB, got ${JSON.stringify(dbCounts)}`);
  }
  const bucketStateRaw = compose(['exec', '-T', 'game-edge', './node_modules/.bin/tsx', '-e', `
    import { HeadBucketCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
    import { storageConfig } from '@gp/hosting';
    void (async () => {
      const { bucket, client: config } = storageConfig(process.env);
      const client = new S3Client(config);
      try {
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
        const list = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
        console.log(JSON.stringify({ bucket, objectCount: list.Contents?.length ?? 0 }));
      } finally { client.destroy(); }
    })();
  `], { capture: true });
  const bucketState = JSON.parse(bucketStateRaw.split('\n').at(-1));
  if (bucketState.objectCount !== 0) {
    throw new Error(`Expected empty S3 bucket ${bucketState.bucket}, got ${bucketState.objectCount} objects`);
  }
  console.log('Verified live production containers refuse seeding and start with 0 games, 0 studios, 7 categories, and an empty bucket');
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
  await mkdir(tlsDir, { recursive: true, mode: 0o700 });
  generateSelfSignedCert(portalHost, `DNS:${portalHost}`, portalKey, portalCert);
  generateSelfSignedCert(`*.${gameDomain}`, `DNS:*.${gameDomain}`, gameKey, gameCert);
  await writeFile(caBundle, `${await readFile(portalCert, 'utf8')}\n${await readFile(gameCert, 'utf8')}`, { mode: 0o600 });

  const subnet = `172.29.${randomBytes(1)[0]}`;
  const values = {
    GP_ENV_FILE: envFile, GP_TLS_DIR: tlsDir, GP_WEB_IMAGE: web, GP_SERVER_IMAGE: server,
    GP_SUBNET: subnet + '.0/24', GP_DYNAMIC_SUBNET: subnet + '.128/25', CADDY_ADDRESS: subnet + '.2', CADDY_PORT: port, CADDY_BIND: '127.0.0.1',
    PORTAL_HOST: portalHost, GAME_DOMAIN: gameDomain, CADDY_ALLOWED_IPS: 'private_ranges',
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
  await verifyBootstrapValidation(envFile);
  verifyProdComposeSecurityOpt(envFile);
  await verifyNoProdFixtureSeeding(envFile);
  await writeFile(override, `services:
  mailpit:
    image: axllent/mailpit:v1.27
    networks: [backend]
    ports: ["127.0.0.1::8025"]
  caddy:
    networks:
      backend:
        aliases: [${portalHost}, ${gameHost}]
  worker:
    environment:
      NODE_EXTRA_CA_CERTS: /run/gp-tls/ca-bundle.pem
    volumes: ["${caBundle}:/run/gp-tls/ca-bundle.pem:ro"]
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
      GP_DEPLOY_ORIGIN: origin, GP_DEPLOY_CERT: portalCert, GP_DEPLOY_OVERRIDE: override };
    const proxy = await readFile('infra/Caddyfile', 'utf8');
    const failedProxy = proxy.replace('respond @blocked 403', 'respond @blocked 403\n\trespond /api/health 503');
    if (failedProxy === proxy) throw new Error('Release smoke could not inject failing health route into Caddyfile');
    for (const sha of [initial, failed, replacement]) {
      const release = join(directory, 'releases', sha);
      await mkdir(release, { recursive: true });
      await copyFile('infra/docker-compose.prod.yml', join(release, 'docker-compose.prod.yml'));
      await writeFile(join(release, 'Caddyfile'), sha === failed ? failedProxy : proxy);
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
    if (performanceRun) {
      compose(['exec', '-T', '-e', 'GP_SEED_FIXTURES=true', 'api', './node_modules/.bin/tsx', 'src/catalog/seed.ts']);
      compose(['exec', '-T', '-e', 'GP_SEED_FIXTURES=true', 'game-edge', './node_modules/.bin/tsx', 'src/seed.ts']);
    } else {
      compose(['exec', '-T', 'api', './node_modules/.bin/tsx', 'src/catalog/bootstrap-categories.ts']);
      compose(['exec', '-T', 'game-edge', './node_modules/.bin/tsx', 'src/ensure-bucket.ts']);
    }
  }
  if (!performanceRun) {
    verifyLiveProdContainerNoFixtures();
    compose(['exec', '-T', '-e', `GP_SMOKE_ADMIN_EMAIL=${adminEmail}`, '-e', `GP_SMOKE_ADMIN_PASSWORD=${adminPassword}`,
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
  }
  const mailpit = compose(['port', 'mailpit', '8025'], { capture: true });
  run('pnpm', ['--filter', '@gp/e2e', 'exec', 'playwright', 'test', '--config=playwright.prod.config.ts',
    ...(performanceRun ? process.argv.slice(3) : [])], {
    env: { ...process.env, GP_SMOKE_PERF: performanceRun ? '1' : '0', GP_SMOKE_ORIGIN: origin, GP_SMOKE_MAILPIT: `http://${mailpit}`,
      GP_SMOKE_PORTAL_CERT: portalCert, GP_SMOKE_GAME_CERT: gameCert, GP_SMOKE_GAME_HOST: gameHost,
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
