/* global console */
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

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

function runWithOutput(executable, args, { env = process.env } = {}) {
  const result = spawnSync(executable, args, {
    env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
  });
  return {
    status: result.status,
    signal: result.signal,
    error: result.error,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function assertRejected(label, result, { status = 1, stderr }) {
  if (result.error || result.signal !== null || result.status !== status || !result.stderr.includes(stderr)) {
    throw new Error(
      `Expected ${label} to exit ${status} with stderr including ${JSON.stringify(stderr)}; ` +
      `got status=${String(result.status)} signal=${String(result.signal)} error=${String(result.error)} ` +
      `stdout=${JSON.stringify(result.stdout)} stderr=${JSON.stringify(result.stderr)}`,
    );
  }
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

  const expectedValidation = `Validated bootstrap inputs for ${portalHost} and *.${gameDomain}.`;
  const positive = runWithOutput('bash', ['infra/bootstrap-vps.sh', '--validate-only', envPath, portalCert, portalKey, gameCert, gameKey, sshPub]);
  if (positive.error || positive.signal !== null || positive.status !== 0 || !positive.stdout.includes(expectedValidation)) {
    throw new Error(`Expected bootstrap-vps.sh positive validation to succeed; got status=${String(positive.status)} stdout=${JSON.stringify(positive.stdout)} stderr=${JSON.stringify(positive.stderr)}`);
  }

  const composeEnvQuoted = join(checkDir, 'compose-quoted.env');
  await writeFile(composeEnvQuoted, `  export PORTAL_HOST='${portalHost}' # prod portal\n  GAME_DOMAIN = "${gameDomain}" # wildcard\n`, { mode: 0o600 });
  const quotedPositive = runWithOutput('bash', ['infra/bootstrap-vps.sh', '--validate-only', composeEnvQuoted, portalCert, portalKey, gameCert, gameKey, sshPub]);
  if (quotedPositive.error || quotedPositive.signal !== null || quotedPositive.status !== 0 || !quotedPositive.stdout.includes(expectedValidation)) {
    throw new Error(`Expected bootstrap-vps.sh Compose quoted env to succeed; got status=${String(quotedPositive.status)} stdout=${JSON.stringify(quotedPositive.stdout)} stderr=${JSON.stringify(quotedPositive.stderr)}`);
  }

  const composeEnvUnquoted = join(checkDir, 'compose-unquoted.env');
  await writeFile(composeEnvUnquoted, `PORTAL_HOST=${portalHost} # unquoted comment\r\nexport GAME_DOMAIN = ${gameDomain} # unquoted\r\n`, { mode: 0o600 });
  const unquotedPositive = runWithOutput('bash', ['infra/bootstrap-vps.sh', '--validate-only', composeEnvUnquoted, portalCert, portalKey, gameCert, gameKey, sshPub]);
  if (unquotedPositive.error || unquotedPositive.signal !== null || unquotedPositive.status !== 0 || !unquotedPositive.stdout.includes(expectedValidation)) {
    throw new Error(`Expected bootstrap-vps.sh Compose unquoted env to succeed; got status=${String(unquotedPositive.status)} stdout=${JSON.stringify(unquotedPositive.stdout)} stderr=${JSON.stringify(unquotedPositive.stderr)}`);
  }

  const expectRejected = (label, args, stderr, options) => {
    const result = runWithOutput(options?.executable ?? 'bash', ['infra/bootstrap-vps.sh', '--validate-only', ...args], options);
    assertRejected(label, result, { status: 1, stderr });
  };
  expectRejected('swapped portal/game certs', [envPath, gameCert, gameKey, portalCert, portalKey, sshPub], `Portal certificate SANs do not cover ${portalHost}`);
  expectRejected('mismatched portal key', [envPath, portalCert, gameKey, gameCert, gameKey, sshPub], 'Portal certificate and key do not match');
  expectRejected('mismatched game key', [envPath, portalCert, portalKey, gameCert, portalKey, sshPub], 'Game certificate and key do not match');

  const nonWildcardCert = join(checkDir, 'single-game.pem');
  const nonWildcardKey = join(checkDir, 'single-game-key.pem');
  generateSelfSignedCert(gameHost, `DNS:${gameHost}`, nonWildcardKey, nonWildcardCert);
  expectRejected('non-wildcard game cert', [envPath, portalCert, portalKey, nonWildcardCert, nonWildcardKey, sshPub], `Game certificate SANs do not cover *.${gameDomain}`);

  const expiredCert = join(checkDir, 'expired-portal.pem');
  const expiredKey = join(checkDir, 'expired-portal-key.pem');
  await generateExpiredCert(checkDir, portalHost, `DNS:${portalHost}`, expiredKey, expiredCert);
  expectRejected('expired portal cert', [envPath, expiredCert, expiredKey, gameCert, gameKey, sshPub], 'Portal certificate is expired');

  const corruptCert = join(checkDir, 'corrupt-portal.pem');
  await writeFile(corruptCert, 'not-a-pem-certificate\n', { mode: 0o600 });
  expectRejected('corrupt portal cert', [envPath, corruptCert, portalKey, gameCert, gameKey, sshPub], 'Portal certificate is invalid');

  const corruptKey = join(checkDir, 'corrupt-portal-key.pem');
  await writeFile(corruptKey, 'not-a-pem-key\n', { mode: 0o600 });
  expectRejected('corrupt portal key', [envPath, portalCert, corruptKey, gameCert, gameKey, sshPub], 'Portal private key is invalid');

  expectRejected('missing openssl', [envPath, portalCert, portalKey, gameCert, gameKey, sshPub], 'openssl is required to validate TLS certificates', {
    executable: '/bin/bash',
    env: { PATH: '/nonexistent' },
  });

  const emptyCommentEnv = join(checkDir, 'empty-comment.env');
  await writeFile(emptyCommentEnv, `PORTAL_HOST= # comment\nGAME_DOMAIN=${gameDomain}\n`, { mode: 0o600 });
  expectRejected('empty-via-comment PORTAL_HOST', [emptyCommentEnv, portalCert, portalKey, gameCert, gameKey, sshPub], 'PORTAL_HOST is missing or invalid in env file');

  console.log('Verified bootstrap-vps.sh per-host TLS validation (positive, Compose env, and 9 negative cases)');
}

async function verifyDeployPreflight() {
  const preflightRoot = join(directory, 'deploy-preflight');
  const preflightEnv = join(preflightRoot, '.env.production');
  const dummyOverride = join(preflightRoot, 'override.yml');
  const preflightSha = '0'.repeat(40);
  await mkdir(preflightRoot, { recursive: true, mode: 0o700 });
  await writeFile(dummyOverride, 'services: {}\n', { mode: 0o600 });

  const baseEnv = { ...process.env };
  delete baseEnv.GP_TLS_DIR;
  const deployEnv = {
    ...baseEnv,
    GP_DEPLOY_MODE: 'local',
    GP_DEPLOY_ROOT: preflightRoot,
    GP_DEPLOY_PROJECT: 'gp-smoke-00000000',
    GP_DEPLOY_ORIGIN: `https://${portalHost}:${port}`,
    GP_DEPLOY_CERT: portalCert,
    GP_DEPLOY_OVERRIDE: dummyOverride,
  };

  const assertLockCleaned = async (label) => {
    const lockExists = await access(join(preflightRoot, '.deploy-lock')).then(() => true, () => false);
    if (lockExists) throw new Error(`Expected .deploy-lock to be cleaned up after ${label}`);
  };

  const tlsFiles = ['portal.pem', 'portal-key.pem', 'game.pem', 'game-key.pem'];
  for (const missingFile of tlsFiles) {
    const partialTlsDir = join(preflightRoot, `missing-${missingFile}`);
    await mkdir(partialTlsDir, { recursive: true, mode: 0o700 });
    for (const file of tlsFiles) {
      if (file !== missingFile) {
        await copyFile(join(tlsDir, file), join(partialTlsDir, file));
      }
    }
    await writeFile(preflightEnv, `GP_TLS_DIR='${partialTlsDir}'\n`, { mode: 0o600 });
    const result = runWithOutput('bash', ['infra/deploy.sh', preflightSha], { env: deployEnv });
    assertRejected(`deploy preflight missing ${missingFile}`, result, { status: 1, stderr: `Missing TLS file: ${missingFile}` });
    await assertLockCleaned(`missing ${missingFile}`);
  }

  await writeFile(preflightEnv, `PORTAL_HOST='${portalHost}'\n`, { mode: 0o600 });
  const missingTlsDirResult = runWithOutput('bash', ['infra/deploy.sh', preflightSha], { env: deployEnv });
  assertRejected('deploy preflight missing GP_TLS_DIR', missingTlsDirResult, { status: 1, stderr: 'Missing GP_TLS_DIR in deployment environment' });
  await assertLockCleaned('missing GP_TLS_DIR');

  const composeForms = [
    ['single-quoted export', `export GP_TLS_DIR='${tlsDir}' # certs\n`],
    ['double-quoted spaced', `  GP_TLS_DIR = "${tlsDir}" # double-quoted\n`],
    ['unquoted CRLF', `GP_TLS_DIR=${tlsDir} # unquoted\r\n`],
  ];
  for (const [label, content] of composeForms) {
    await writeFile(preflightEnv, content, { mode: 0o600 });
    const result = runWithOutput('bash', ['infra/deploy.sh', preflightSha], { env: deployEnv });
    assertRejected(`deploy preflight ${label}`, result, { status: 1, stderr: 'Release bundle is incomplete' });
    await assertLockCleaned(label);
  }
  console.log('Verified deploy.sh TLS pre-flight, Compose env parsing, and lock cleanup');
}

function httpsGuardRequest({ port: targetPort, servername, hostHeader, path, ca, headers = {} }) {
  return new Promise((resolvePromise, reject) => {
    const req = https.request({
      host: '127.0.0.1',
      port: targetPort,
      path,
      method: 'GET',
      headers: { host: hostHeader, ...headers },
      ca,
      rejectUnauthorized: true,
      ...(servername ? { servername } : {}),
      checkServerIdentity: () => undefined,
    }, (res) => {
      const fingerprint256 = res.socket.getPeerCertificate().fingerprint256;
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolvePromise({
          statusCode: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          fingerprint256,
        });
      });
    });
    req.setTimeout(5_000, () => {
      req.destroy(new Error(`HTTPS request timed out for ${hostHeader}${path}`));
    });
    req.on('error', reject);
    req.end();
  });
}

async function verifyCaddyGuard() {
  const guardContainer = `${project}-guard`;
  const [portalPem, gamePem] = await Promise.all([readFile(portalCert, 'utf8'), readFile(gameCert, 'utf8')]);
  const expectedPortalFingerprint = new X509Certificate(portalPem).fingerprint256;

  run('docker', [
    'run', '-d', '--name', guardContainer,
    '-p', '127.0.0.1::2443',
    '-v', `${resolve('infra/Caddyfile')}:/etc/caddy/Caddyfile:ro`,
    '-v', `${tlsDir}:/run/gp-tls:ro`,
    '-e', `PORTAL_HOST=${portalHost}`,
    '-e', `GAME_DOMAIN=${gameDomain}`,
    '-e', 'CADDY_ALLOWED_IPS=203.0.113.0/24',
    '-e', 'CADDY_TRUSTED_PROXIES=203.0.113.0/24',
    'caddy:2.10-alpine',
  ], { capture: true });

  try {
    const portMapping = run('docker', ['port', guardContainer, '2443/tcp'], { capture: true });
    const match = portMapping.match(/:(\d+)$/m);
    if (!match) throw new Error(`Could not determine mapped port for ${guardContainer}: ${portMapping}`);
    const guardPort = Number(match[1]);

    const deadline = Date.now() + 15_000;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        const probe = await httpsGuardRequest({ port: guardPort, servername: portalHost, hostHeader: portalHost, path: '/', ca: portalPem });
        if (probe.statusCode === 403) {
          ready = true;
          break;
        }
      } catch {
        // Wait for Caddy TLS listener to come up.
      }
      await delay(250);
    }
    if (!ready) throw new Error(`Ephemeral Caddy guard container did not become ready within 15s on port ${guardPort}`);

    const checks = [
      { label: 'portal /', servername: portalHost, hostHeader: portalHost, path: '/', ca: portalPem },
      { label: 'portal /api/health', servername: portalHost, hostHeader: portalHost, path: '/api/health', ca: portalPem },
      { label: 'portal / with spoofed CF-Connecting-IP', servername: portalHost, hostHeader: portalHost, path: '/', ca: portalPem, headers: { 'CF-Connecting-IP': '203.0.113.5' } },
      { label: 'portal /api/health with spoofed CF-Connecting-IP', servername: portalHost, hostHeader: portalHost, path: '/api/health', ca: portalPem, headers: { 'CF-Connecting-IP': '203.0.113.5' } },
      { label: 'game / with spoofed CF-Connecting-IP', servername: gameHost, hostHeader: gameHost, path: '/', ca: gamePem, headers: { 'CF-Connecting-IP': '203.0.113.5' } },
      { label: 'unknown host /', servername: 'unknown.local.test', hostHeader: 'unknown.local.test', path: '/', ca: portalPem, expectFingerprint: expectedPortalFingerprint },
      { label: 'SNI-less /', servername: undefined, hostHeader: '127.0.0.1', path: '/', ca: portalPem, expectFingerprint: expectedPortalFingerprint },
    ];
    for (const check of checks) {
      const res = await httpsGuardRequest({
        port: guardPort,
        servername: check.servername,
        hostHeader: check.hostHeader,
        path: check.path,
        ca: check.ca,
        headers: check.headers,
      });
      if (res.statusCode !== 403) {
        throw new Error(`Expected Caddy guard 403 for ${check.label}, got ${res.statusCode}`);
      }
      if (check.expectFingerprint && res.fingerprint256 !== check.expectFingerprint) {
        throw new Error(`Expected portal fallback cert fingerprint for ${check.label}, got ${res.fingerprint256}`);
      }
    }

    const healthResult = runWithOutput('docker', [
      'exec', guardContainer, 'wget', '--no-check-certificate', '-q', '-S', '-O', '/dev/null', 'https://127.0.0.1:2443/__caddy_health',
    ]);
    if (healthResult.error || healthResult.status !== 0 || !healthResult.stderr.includes('200 OK')) {
      throw new Error(`Expected loopback /__caddy_health to return 200 OK, got status=${String(healthResult.status)} stderr=${JSON.stringify(healthResult.stderr)}`);
    }
    console.log('Verified Caddy gp_guard 403 allowlist, spoofed CF-Connecting-IP rejection, and loopback /__caddy_health 200');
  } finally {
    run('docker', ['rm', '-f', guardContainer], { tolerate: true, capture: true });
  }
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
  await verifyDeployPreflight();
  await verifyCaddyGuard();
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
    const unhealthy = '4'.repeat(40);
    const deployEnv = { ...process.env, GP_DEPLOY_MODE: 'local', GP_DEPLOY_ROOT: directory, GP_DEPLOY_PROJECT: project,
      GP_DEPLOY_ORIGIN: origin, GP_DEPLOY_CERT: portalCert, GP_DEPLOY_OVERRIDE: override };
    const proxy = await readFile('infra/Caddyfile', 'utf8');
    const failedProxy = proxy.replace('respond @blocked 403', 'respond @blocked 403\n\trespond /api/health 503');
    if (failedProxy === proxy) throw new Error('Release smoke could not inject failing health route into Caddyfile');
    const composeTemplate = await readFile('infra/docker-compose.prod.yml', 'utf8');
    const unhealthyCompose = composeTemplate
      .replace(
        'command: ["./node_modules/.bin/tsx", "src/runner.ts"]',
        'restart: "no"\n    command: ["sh", "-c", "echo diag-marker-worker >&2; exit 1"]',
      )
      .replace(
        'command: ["./node_modules/.bin/tsx", "src/main.ts"]',
        'restart: "no"\n    command: ["sh", "-c", "echo diag-marker-game-edge >&2; exit 1"]',
      );
    if (
      unhealthyCompose === composeTemplate
      || !unhealthyCompose.includes('diag-marker-worker')
      || !unhealthyCompose.includes('diag-marker-game-edge')
    ) {
      throw new Error('Release smoke could not inject unhealthy worker and game-edge commands into docker-compose.prod.yml');
    }
    for (const sha of [initial, failed, replacement, unhealthy]) {
      const release = join(directory, 'releases', sha);
      await mkdir(release, { recursive: true });
      await writeFile(join(release, 'docker-compose.prod.yml'), sha === unhealthy ? unhealthyCompose : composeTemplate);
      await writeFile(join(release, 'Caddyfile'), sha === failed ? failedProxy : proxy);
      run('docker', ['tag', web, `gp-release-web:sha-${sha}`]);
      run('docker', ['tag', server, `gp-release-server:sha-${sha}`]);
    }
    const secretsToCheck = [postgresPassword, values.BETTER_AUTH_SECRET, values.GAME_PREVIEW_SECRET, values.S3_SECRET_ACCESS_KEY];
    const assertNoSecretLeak = (label, text) => {
      for (const secret of secretsToCheck) {
        if (text.includes(secret)) {
          throw new Error(`Secret value leaked in ${label} output`);
        }
      }
    };
    compose(['up', '-d', 'mailpit']);
    run('bash', ['infra/deploy.sh', initial], { env: deployEnv });
    const failedResult = runWithOutput('bash', ['infra/deploy.sh', failed], { env: deployEnv });
    const releaseState = async () => (await readFile(join(directory, 'release-state'), 'utf8')).trim();
    assertRejected(`failed release ${failed}`, failedResult, { status: 1, stderr: `Release ${failed} failed.` });
    if (await releaseState() !== initial) {
      throw new Error('Release smoke failed to retain the first release');
    }
    const failedBanner = `Release ${failed} failed.`;
    const failedBannerIndex = failedResult.stderr.indexOf(failedBanner);
    if (failedBannerIndex === -1) {
      throw new Error(`Expected failed release stderr to include banner ${JSON.stringify(failedBanner)}; got:\n${failedResult.stderr}`);
    }
    const afterFailedBanner = failedResult.stderr.slice(failedBannerIndex + failedBanner.length);
    const rollbackMatch = afterFailedBanner.match(/\n(?:\[\+\]\s|\s*(?:[✔⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+)?Container\s+|Automatic rollback failed\b)/);
    const failedDiagSegment = (rollbackMatch ? afterFailedBanner.slice(0, rollbackMatch.index) : afterFailedBanner).trim();
    if (!failedDiagSegment) {
      throw new Error(`Expected non-empty failed release diagnostics after ${JSON.stringify(failedBanner)}`);
    }
    const diagLines = failedDiagSegment.split(/\r?\n/);
    const logLinePattern = /^(?:[a-z0-9-]+-)?(?:api|web|worker|game-edge|caddy)-\d+\s+\|/;
    const psOutput = diagLines.filter((line) => !logLinePattern.test(line)).join('\n');
    if (!/\bNAME\b.*\bSERVICE\b.*\bSTATUS\b/.test(psOutput) || !/\bcaddy\b/.test(psOutput) || !/\bapi\b/.test(psOutput)) {
      throw new Error(`Expected failed release diagnostics to include ps -a output for caddy and api; got:\n${failedDiagSegment}`);
    }
    if (failedDiagSegment.includes('=== Logs for ')) {
      throw new Error(`Expected matched=0 diagnostics without per-service "=== Logs for " headers; got:\n${failedDiagSegment}`);
    }
    const logLines = diagLines.filter((line) => logLinePattern.test(line));
    if (logLines.length === 0) {
      throw new Error(`Expected matched=0 container log lines ("<service>-1  | ...") in failed release diagnostics; got:\n${failedDiagSegment}`);
    }
    if (logLines.length > 100 || diagLines.length > 120 || failedDiagSegment.length > 64 * 1024) {
      throw new Error(
        `Expected bounded failed release diagnostics (<=100 log lines, <=120 total lines, <=64 KiB); ` +
        `got logLines=${logLines.length} totalLines=${diagLines.length} bytes=${failedDiagSegment.length}`,
      );
    }
    assertNoSecretLeak('failed release', failedResult.stderr);
    console.log('Release smoke verified first deployment, matched=0 diagnostics, and automatic rollback');

    const unhealthyResult = runWithOutput('bash', ['infra/deploy.sh', unhealthy], { env: deployEnv });
    assertRejected(`unhealthy release ${unhealthy}`, unhealthyResult, { status: 1, stderr: `Release ${unhealthy} failed.` });
    if (await releaseState() !== initial) {
      throw new Error('Release smoke failed to retain initial release after unhealthy release');
    }
    for (const expectedMarker of ['=== Logs for worker (state=', '=== Logs for game-edge (state=', 'diag-marker-worker', 'diag-marker-game-edge']) {
      if (!unhealthyResult.stderr.includes(expectedMarker)) {
        throw new Error(`Expected unhealthy release stderr to include ${JSON.stringify(expectedMarker)}; got:\n${unhealthyResult.stderr}`);
      }
    }
    assertNoSecretLeak('unhealthy release', unhealthyResult.stderr);
    console.log('Release smoke verified multi-service unhealthy diagnostics (</dev/null loop) and automatic rollback');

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
