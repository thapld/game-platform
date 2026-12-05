# Changelog

## Unreleased — Events Partition Deadlock Fix (40P01)
- Added additive migration `0010_ensure_events_partition_lock_order.sql` with `pg_advisory_xact_lock` serialization and canonical `users -> games -> events -> events_default` lock order in `ensure_events_partition`, plus `dropEventsPartition` and API in-flight coalescing.
- Hardened `purge-accounts` (`apps/worker/src/stats/aggregate.ts`) and `refreshCatalogTrends` (`apps/worker/src/stats/trending.ts`) with `ROW EXCLUSIVE` table locks to prevent `ShareRowExclusiveLock` / `RowExclusiveLock` inversion cycles.
- Verified with `pnpm check` (33/33) and `pnpm e2e` (26/26) plus new concurrency tests in `apps/api/test/events-partition.test.ts` and `apps/worker/test/stats-revenue.test.ts`.

## Unreleased — PR #7 & PR #8 Infra Review Follow-ups
- Aligned `.env` parsing (`read_env_value`) in `infra/bootstrap-vps.sh` and `infra/deploy.sh` with Docker Compose, separated OpenSSL cert/key/expiry diagnostics in `bootstrap-vps.sh`, and isolated `while read` stdin (`</dev/null`) in `deploy.sh`'s `dump_unhealthy_logs`.
- Added `verifyDeployPreflight` and `verifyCaddyGuard` in `scripts/prod-smoke.mjs`, tightened negative bootstrap assertions and failed/unhealthy release diagnostic checks (`matched=0` and multi-service `matched=1`), and hardened SNI-less/unknown-host 404 and dynamic `gameDomain` assertions in `e2e/tests/production.spec.ts`.
- Verified with `bash -n infra/deploy.sh infra/bootstrap-vps.sh`, `pnpm check` (33/33), `pnpm prod:smoke`, and `pnpm release:smoke`.

## Unreleased — Seed-Guard Test Timeout Fix
- Deferred heavy `@gp/db` / `@aws-sdk/client-s3` imports via dynamic `import()` after `assertFixtureSeedAllowed(process.env)` in `apps/api/src/catalog/seed.ts` and `apps/game-edge/src/seed.ts`.
- Switched spawn tests in `apps/api/test/fixture-policy.test.ts` and `apps/game-edge/test/seed-guard.test.ts` to async `execFile` with a `10_000 ms` child timeout and `15_000 ms` per-test timeout (no global timeout change, no assertion loosened).
- Verified with `pnpm check`, 10x sequential Vitest repeat, 6-way concurrent Vitest run, and `GP_SEED_FIXTURES=true` dynamic-import checks.

## Unreleased — Flaky No-JS Auth E2E Fix
- Fixed navigation race in `e2e/tests/auth.spec.ts` (`login and register forms never leak credentials into the URL when submitted with JS disabled`) by awaiting `page.waitForURL((url) => url.pathname === action, { waitUntil: 'load' })` before `form.evaluate((el) => (el as HTMLFormElement).submit())`.
- Eliminated intermittent `page.goto: Navigation to "http://localhost:3100/register" is interrupted by another navigation to "http://localhost:3100/api/auth/sign-in/email"` failures when `page.waitForLoadState('load')` short-circuited on the already-loaded form page.
- Verified with `pnpm check` (33/33), `pnpm e2e` (26/26), and 30-repeat `--workers=2` runs (30/30 passed vs 14/30 failures on `main`).

## Unreleased — Production No-Fixtures & Guarded Purge
- Refused `apps/api/src/catalog/seed.ts` and `apps/game-edge/src/seed.ts` in `NODE_ENV=production` unless `GP_SEED_FIXTURES=true` is set, and switched `infra/deploy.sh` to idempotent `bootstrap:categories` and `ensure:bucket`.
- Added `apps/api/src/catalog/purge-fixtures.ts` (`--dry-run` default, explicit `--execute`, fail-closed FK/user/S3 guards, and `LOCK TABLE users, games IN ROW EXCLUSIVE MODE` deadlock prevention) with unit/concurrency tests.
- Updated `scripts/prod-smoke.mjs`, `scripts/release-smoke.mjs`, and `e2e/tests/production.spec.ts` to verify zero demo fixtures on clean production boots.

## Unreleased — VPS Postgres Seccomp
- Scoped `security_opt: [seccomp:unconfined]` exclusively to the `postgres` service in `infra/docker-compose.prod.yml` so PostgreSQL 16 starts on the CentOS 7 VPS kernel.
- Added bounded failure diagnostics (`docker compose ps`, `postgres` and app logs) in `infra/deploy.sh` when readiness checks fail.
- Verified with `scripts/prod-smoke.mjs` and `scripts/release-smoke.mjs` assertions for `postgres` `seccomp:unconfined` and deploy failure diagnostics.

## Unreleased — Per-Host Origin TLS
- Split production origin TLS into separate portal (`portal.pem`/`portal-key.pem`) and wildcard game (`game.pem`/`game-key.pem`) certificates in `infra/Caddyfile` with SNI matching.
- Updated `infra/bootstrap-vps.sh` and `infra/deploy.sh` to validate and require all 4 TLS files, rejecting mismatched keys or missing SANs.
- Added an SNI-pinning TLS verification test in `e2e/tests/production.spec.ts` and negative bootstrap validation cases in `scripts/prod-smoke.mjs`.

## Unreleased — Stitch Five New Screens
- Added Stitch-aligned layouts for `/register`, `/forgot-password`, and public bilingual `/docs/sdk` documentation linked from Studio.
- Added `/studio/games/<gameId>` management and the 3-step `/studio/games/<gameId>/builds/new` upload wizard with 409/503 recovery and `retry-checks`.
- Added per-game `displayMode` (`landscape`/`portrait`/`adaptive`), `prerollEnabled`, and `rewardedEnabled` playback settings across DB migration `0009`, API, player, and Studio preview.

## Unreleased — v1.1 T7
- Publish web and server images to GHCR after successful push CI on the current main commit.
- Add VPS bootstrap and SHA-based deployment with health checks and application rollback.
- Add a public Playwright smoke check and a local Docker rehearsal for both rollback paths.

## Unreleased — v1.1 Wave 2
- Restricted new accounts to players aged 13 or older, kept Google and email sign-in, and added localized policies, JSON export, account deletion and versioned Studio consent.
- Added Studio preview and submission, game lifecycle and featured tools, trending and badges, responsive cover uploads, QA reports, and house ads.
- Switched protocol schemas to Zod Mini and added a gzip budget test for both browser SDK formats.

## Unreleased — v1.1 Wave 1
- Added isolated game origins, a production game-edge server, and a stable portal URL for the browser SDK.
- Switched local and CI storage to RustFS and streamed Studio ZIP uploads through the API.
- Added SDK account linking, the disable-chat setting, game error capture, and launch-time analytics.

## Unreleased — Portal MVP (S0–S9)
- Built the bilingual (`en`/`vi`) Next.js portal, Fastify API, Better Auth + RS256 JWKS game tokens, MinIO/R2 `game-edge` hosting, and BullMQ build/stats/revenue workers.
- Implemented `GPSDK` and `host-bridge` (`MessageChannel` handshake, mock/H5/house ads, achievements/XP, cloud saves, leaderboards, and gameplay-gated banners) plus the Unity WebGL plugin and template.
- Hardened session-validated event rate limits, trusted-proxy IP handling, POST auth forms, and cold production `next build && next start` E2E + Stitch visual verification.
