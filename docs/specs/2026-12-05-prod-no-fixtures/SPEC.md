# SPEC: Production no-fixtures policy, bootstrap split & owner-gated demo cleanup

> Status: **Ready for approval (D37)**. Addresses Release run `47494562757` (commit `86bb9c4`), whose first production deploy logged `migrations applied successfully!` followed by `Stitch catalog fixtures are ready` because `infra/deploy.sh` seeded the Stitch demo catalog and Target Tap sample objects on initial release.

## 1. Goal
Prevent production deployments from ever seeding the Stitch demo catalog (`kinetic-fixture` studio, 9 demo games) or Target Tap sample storage objects (`games/sample/demo/*`) by separating production-safe bootstrap (7 canonical `categories` + idempotent `S3_BUCKET` creation) from fixture seeding, guarding both seed scripts behind an explicit opt-in flag (`GP_SEED_FIXTURES=true`, default off in production), keeping production/release/deployed smoke tests meaningful with zero demo fixtures, and providing a reviewed, dry-run-first cleanup script and owner-gated manual runbook to purge the demo rows and objects already present in production.

## 2. Codebase Map & Top 3 Riskiest Files
```
infra/deploy.sh                       VPS release deploy; currently runs catalog & game-edge seed.ts on first deploy
infra/docker-compose.prod.yml         Production Compose (9 services; x-server sets NODE_ENV=production; migrate runs drizzle-kit only)
Dockerfile.server                     Bundles apps/{api,game-edge,worker} and packages/* with NODE_ENV=production
apps/api/src/catalog/{fixtures,seed}.ts   7 canonical categories + kinetic-fixture studio + 9 Stitch demo games (no prod guard)
apps/game-edge/src/seed.ts            Creates S3_BUCKET if missing + uploads games/sample/demo/* (no prod guard)
apps/api/src/studio/routes.ts         Requires categories rows for game creation (400 Unknown category) and dashboard dropdown
scripts/prod-smoke.mjs                Local Docker rehearsal for pnpm prod:smoke, pnpm release:smoke, and pnpm e2e --project=perf
e2e/tests/{production,deployed,perf}.spec.ts  Production loopback smoke, live release smoke, and Lighthouse perf checks
e2e/{playwright.config,game-edge-env}.ts      Local dev/E2E test runner and env (uses separate game_platform_e2e DB & bucket)
.github/workflows/release.yml         Read-only context (MUST NOT TOUCH): deploys infra/ and runs pnpm e2e --project=deployed
```

Top 3 riskiest files (base `HEAD`, 1-based lines):
1. `infra/deploy.sh:134-142`: `start_release()` runs `src/catalog/seed.ts` and `game-edge`'s `src/seed.ts` when `[ -z "$current" ]` (`:137-140`). Removing those two calls without replacing their two non-fixture side effects — inserting the 7 canonical `categories` (`apps/api/src/catalog/fixtures.ts:4-12`, required by `games.category_id` FK in `packages/db/migrations/0000_catalog.sql:36` and `apps/api/src/studio/routes.ts:99-100,120`) and creating `S3_BUCKET` (`apps/game-edge/src/seed.ts:13-18`, the only non-test `CreateBucketCommand` in the repo) — would break real Studio game creation (`400 Unknown category`) and build/cover uploads (`NoSuchBucket`) on fresh deployments and local smoke stacks.
2. `e2e/tests/deployed.spec.ts:3-20`: executed automatically after every VPS deploy by `.github/workflows/release.yml:120-123` (failure triggers `deploy.sh --rollback`). Currently hardcodes `/game/neon-drift-2099` and `g-sample.demotevi.space` (`:12-19`), which will fail once demo fixtures are cleaned from production. Conversely, asserting `/game/neon-drift-2099` is `404` inside `deployed.spec.ts` would break the deploy of this PR *before* the owner runs the manual cleanup runbook. It must pass cleanly both before cleanup (demo rows still present), after cleanup (0 games), and after real studios publish games.
3. `apps/api/src/catalog/purge-fixtures.ts` (new) + `apps/api/src/catalog/seed.ts:6-21` / `apps/game-edge/src/seed.ts:6-35`: deleting rows or S3 objects in production carries irreversible data-loss risk if identifiers are loose or if a real studio later created data referencing `kinetic-fixture` or a colliding slug. Cleanup must default to read-only dry-run, match strictly by known fixture IDs/slugs + `studio_id = 'kinetic-fixture'` and the exact 4 `games/sample/demo/*` keys, fail closed on unexpected collisions, and preserve `categories` and `S3_BUCKET`.

## 3. Design

### 3.1 Root-Cause Inventory (Where Seed Is Wired)
- **Production deploy (`infra/deploy.sh:137-140`)**: the sole production caller. On initial deploy (`[ -z "$current" ]`), it ran `api`'s `src/catalog/seed.ts` (inserting studio `kinetic-fixture`, 7 `categories`, and 9 `games` — **zero `users`, `accounts`, or `builds` rows**) and `game-edge`'s `src/seed.ts` (creating `S3_BUCKET` and uploading 4 objects under `games/sample/demo/`).
- **`infra/docker-compose.prod.yml:68-75` & `packages/db/package.json:19`**: `migrate` runs `./node_modules/.bin/drizzle-kit migrate` only; no seed script lives in `packages/db`.
- **`Dockerfile.server:12,16-19,21`**: does not invoke any seed script, but copies `apps/api`, `apps/game-edge`, and `packages/sample-game` into the production image with `NODE_ENV=production`, so the seed scripts exist in the container and previously lacked any production guard.
- **Local dev / E2E / smoke**: `README.md:14,16` (manual local dev), `e2e/playwright.config.ts:18,30` (local E2E against `game_platform_e2e` / `game-builds-e2e`), and `scripts/prod-smoke.mjs:219-220` (`pnpm prod:smoke` and `--perf`).

### 3.2 Split Production-Safe Bootstrap from Demo Fixtures
- **Canonical categories (`apps/api/src/catalog/categories.ts` + `apps/api/src/catalog/bootstrap-categories.ts`)**:
  - Extract `defaultCategories` (the 7 canonical portal taxonomy entries: `action`, `racing`, `two-player`, `shooting`, `puzzle`, `sports`, `adventure`, matching `apps/web/app/[locale]/(portal)/copy.ts:2-6`) into `apps/api/src/catalog/categories.ts`. Re-export as `fixtureCategories` in `apps/api/src/catalog/fixtures.ts` for backwards compatibility with existing imports.
  - Add `apps/api/src/catalog/bootstrap-categories.ts` (and `"bootstrap:categories"` script in `apps/api/package.json`): exports `bootstrapCategories(db)` and CLI entrypoint that inserts `defaultCategories` with `.onConflictDoNothing()`, touching **only** `categories` (never `studios` or `games`).
- **Idempotent S3 bucket provisioning (`apps/game-edge/src/ensure-bucket.ts`)**:
  - Extract `ensureBucket(client, bucket)` (`HeadBucketCommand` → on HTTP 404 `CreateBucketCommand`; throws on other errors) into `apps/game-edge/src/ensure-bucket.ts` (and `"ensure:bucket"` script in `apps/game-edge/package.json`). Writes **zero** S3 objects.
  - Reuse `ensureBucket` inside `apps/game-edge/src/seed.ts`.
- **Production deploy wiring (`infra/deploy.sh:134-142`)**:
  - Remove the `src/catalog/seed.ts` and `apps/game-edge/src/seed.ts` calls completely from `start_release()`.
  - Replace them with idempotent production bootstrap calls that run on every deploy (safe on both first deploy and subsequent deploys, and require zero DB migrations):
    ```bash
    compose "$target" exec -T api ./node_modules/.bin/tsx src/catalog/bootstrap-categories.ts &&
      compose "$target" exec -T game-edge ./node_modules/.bin/tsx src/ensure-bucket.ts &&
    ```
  - Note: `apps/worker/src/operations/synthetic.ts:48-67`, `apps/web/app/[locale]/(portal)/page.tsx:74`, `apps/web/app/[locale]/(portal)/browse/page.tsx:60`, and `apps/web/app/sitemap.ts:18-22` already handle 0 published games cleanly without error or false alerts.

### 3.3 Explicit Opt-In Guard on Both Seed Scripts (`GP_SEED_FIXTURES`)
- Add a small exported guard helper (e.g. `assertFixtureSeedAllowed(env = process.env)` in `apps/api/src/catalog/seed-guard.ts` and matching check in `apps/game-edge/src/seed.ts`, or shared via a helper in each app since `pnpm-lock.yaml` must not change):
  - **Rule**: when `env.NODE_ENV === 'production'`, seeding is **disabled by default** and **refuses to run** (throws / exits with code `1` and clear message naming `GP_SEED_FIXTURES=true`) unless `env.GP_SEED_FIXTURES === 'true'`.
  - In non-production (`NODE_ENV !== 'production'`, e.g. local dev `README.md:14,16` and `e2e/playwright.config.ts:18,30`), seeding remains allowed by default (unless explicitly disabled with `GP_SEED_FIXTURES=false`), and `e2e/game-edge-env.ts` also sets `GP_SEED_FIXTURES: 'true'` explicitly in `catalogEnv` so E2E intent is unmistakable.
  - Production `.env.production`, `infra/docker-compose.prod.yml`, `infra/deploy.sh`, and `.github/workflows/release.yml` **never** set `GP_SEED_FIXTURES`.
  - Document `GP_SEED_FIXTURES` as a commented dev/perf-only note in `.env.example` (never enabled by default).

### 3.4 Fixture-Free Production, Release, and Deployed Smokes
- **Live deployed smoke (`e2e/tests/deployed.spec.ts`, run by `.github/workflows/release.yml:120` via `E2E_BASE_URL="$PORTAL_ORIGIN" pnpm e2e --project=deployed`)**:
  - Remove all dependencies on `/game/neon-drift-2099` and `g-sample.demotevi.space` (and do **not** assert `/game/neon-drift-2099` returns 404, so deploying this PR succeeds *before* the manual cleanup runbook runs, and continues passing after cleanup and after real games are published).
  - Verify against `baseURL` (`E2E_BASE_URL`) and `GAME_ORIGIN_PATTERN` (already exported in `.github/workflows/release.yml:23`, defaulting to `https://g-{gameId}.demotevi.space`):
    1. `GET /api/health` (`Cache-Control: no-cache`) → `200`, `{ status: 'ok' }`.
    2. `GET /.well-known/jwks.json` → `200`, RSA key (`keys[0].kty === 'RSA'`).
    3. `GET /sdk/v1.js` → `200`, `content-type` contains `javascript`, non-empty body.
    4. Separate game origin health: `GET <gameOriginFor('health')>/health` (computed via `pattern.replace('{gameId}', 'health')`, no new `@gp/e2e` dependency) → `200`, body `'ok'`, `origin !== baseURL`, `protocol === 'https:'` (proves Cloudflare wildcard DNS + Full (strict) wildcard Origin TLS + Origin Rule `:2443` + Caddy wildcard vhost + `game-edge:8787` without demo data).
    5. Separate game origin negative asset check: `GET <gameOriginFor('health')>/nonexistent/index.html` → `404`.
    6. Portal SSR routes render HTTP 200 with visible headings on `/`, `/browse`, `/docs/sdk`, and `/login` (works identically for empty catalog and populated real catalog).
- **Local Docker production & release smoke (`scripts/prod-smoke.mjs` + `e2e/tests/production.spec.ts`)**:
  - Add `verifyNoProdFixtureSeeding(envPath)` alongside `verifyProdComposeSecurityOpt(envPath)` in `scripts/prod-smoke.mjs`:
    - Inspects rendered `infra/docker-compose.prod.yml` JSON to assert `services.migrate.command` is `drizzle-kit migrate` (no seed), and no service sets `GP_SEED_FIXTURES`.
    - Inspects `infra/deploy.sh` to assert it invokes `bootstrap-categories.ts` and `ensure-bucket.ts`, and does not invoke `src/catalog/seed.ts` or `game-edge ... src/seed.ts`.
  - In `pnpm prod:smoke` (non-`--release`, non-`--perf`): run `bootstrap-categories.ts` and `ensure-bucket.ts` instead of `seed.ts`.
  - In `pnpm prod:smoke` and `pnpm release:smoke` (non-`--perf`): **before** creating the ephemeral QA user or running Playwright, verify on the live production Compose containers that:
    1. Running `api`'s `src/catalog/seed.ts` under default production env exits non-zero.
    2. Running `game-edge`'s `src/seed.ts` under default production env exits non-zero.
    3. Database has exactly `0` rows in `games`, `0` rows in `studios`, and `7` rows in `categories`; S3 bucket exists and has `0` objects.
  - Update `e2e/tests/production.spec.ts` (and Caddy alias `g-production-smoke.games.local.test` in `scripts/prod-smoke.mjs:22,177`) to exercise the full fixture-free lifecycle:
    1. Test 1 (SNI cert check): unchanged per-host certificate verification for `play.local.test` and `g-production-smoke.games.local.test`.
    2. Test 2 (fixture-free portal + studio upload + publish + play):
       - Visits `/` and asserts clean empty-catalog state (`All games` heading visible, `Neon Drift 2099` not visible), confirms `GET /game/neon-drift-2099` returns `404`, checks `/api/health`, `/.well-known/jwks.json`, and `https://g-production-smoke.games.local.test:<port>/health` (`200 ok`).
       - Registers a new developer via `/register`, verifies email via Mailpit, signs in, creates `Smoke Studio`, QA (`qa-smoke@example.test`) approves `Smoke Studio`.
       - Creates game `production-smoke` (category `action`, proving `bootstrap-categories.ts` worked), uploads the 11 MB `sampleArchive` ZIP through Caddy (proving `ensure-bucket.ts` worked and Caddy >10 MB multipart works), waits for `'Ready for preview'`.
       - Completes studio preview test & submission (`POST /api/studio/builds/:id/tested` + `POST /api/studio/builds/:id/submit`), QA checks preview URL + records the 3 runtime checks (`init`, `loadingStop`, `gameplayStart`) + approves build (`POST /api/qa/builds/:id/review` `{ decision: 'approve' }`).
       - Visits `/browse` (uncached `revalidate: false`) to confirm `'Smoke build'` is published, then visits `/game/production-smoke`, clicks `'Start playing'`, confirms preroll ad dialog, clicks `'Continue to game'`, and verifies the iframe loads `https://g-production-smoke.games.local.test:<port>/<buildId>/` with SDK status `'Connected to portal'`.
  - In `pnpm e2e --project=perf` (`scripts/prod-smoke.mjs --perf`): because `e2e/tests/perf.spec.ts:16` benchmarks Lighthouse LCP on `/` and `/game/neon-drift-2099` on an ephemeral local loopback stack, explicitly opt into seeding with `-e GP_SEED_FIXTURES=true` on the `api` and `game-edge` `exec` commands only in `--perf` mode.

### 3.5 Separate, Reviewed Cleanup Script for Already-Seeded Production Data
- Create `apps/api/src/catalog/purge-fixtures.ts` (bundled into `Dockerfile.server` via `COPY apps/api apps/api` at `Dockerfile.server:16`; add `"purge:fixtures"` script in `apps/api/package.json`).
- **Exact target allowlist** (derived from `apps/api/src/catalog/fixtures.ts` and `apps/game-edge/src/seed.ts`):
  - **Studio**: `id = 'kinetic-fixture'` (and `ref_code = 'kinetic-fixture'`).
  - **Games (9 exact `(id, slug)` pairs, all must also have `studio_id = 'kinetic-fixture'`)**:
    - `('sample', 'neon-drift-2099')`
    - `('smash-karts-arena', 'smash-karts-arena')`
    - `('moto-x3m-canyon', 'moto-x3m-canyon')`
    - `('sky-striker-ace', 'sky-striker-ace')`
    - `('dungeon-dash-quest', 'dungeon-dash-quest')`
    - `('soccer-legends-2p', 'soccer-legends-2p')`
    - `('prism-block-blast', 'prism-block-blast')`
    - `('rooftop-defenders', 'rooftop-defenders')`
    - `('sunny-valley-farm', 'sunny-valley-farm')`
  - **Storage objects (4 exact keys under `games/sample/demo/`)**:
    - `games/sample/demo/index.html`
    - `games/sample/demo/game.js`
    - `games/sample/demo/style.css`
    - `games/sample/demo/__manifest.json`
  - **Explicitly preserved (NEVER deleted)**:
    - All 7 canonical `categories` rows.
    - The S3 bucket (`S3_BUCKET`) itself and all non-fixture prefixes.
    - All `users`, `accounts`, `sessions`, real `studios`, and real `games`.
- **Execution & safety contract**:
  - **Default mode = dry-run** (no flags or `--dry-run`): read-only inspection only. Verifies S3 targets (`Prefix: 'games/sample/demo/'`), then runs Postgres target inspection inside a single `db.transaction` starting with `LOCK TABLE users, games IN ROW EXCLUSIVE MODE` (enforcing D29's `users -> games -> events` lock order before `SELECT ... FOR UPDATE`), prints JSON/structured summary of matched games, matched studio, dependent row counts across all FK tables referencing `games` or `studios`, matched S3 keys, and preserved category count. Exits `0` if clean or ready, exits non-zero if any safety violation (including blocking dependent rows) is found. Never prints secrets or connection strings.
  - **Dependent-row policy (D38)**:
    - **ABORT before deleting anything** (in both `--dry-run` and `--execute`) if any row references the fixture games or `kinetic-fixture` studio in account, studio, money, or definition FK tables: `favorites`, `likes`, `ratings`, `scores`, `cloud_data`, `achievements_user`, `achievements_def`, `leaderboards_def`, `game_reports`, `builds`, `house_ads`, `studio_members`, `studio_agreements`, `game_backend_domains`, `studio_game_definitions`, `revenue_allocations` (both `game_id` and `studio_id = 'kinetic-fixture'`), and any other FK referencing `games` or `studios` (enforced by a migration-coverage test).
    - **ALLOW (report counts in dry-run, then delete in `--execute`)** only anonymous telemetry (`user_id IS NULL` only for `play_sessions` and `events`, plus `daily_game_stats` which has no user column) generated by synthetic checks and smoke tests; any `play_sessions` or `events` row with `user_id IS NOT NULL` triggers a safety abort in both dry-run and `--execute`, and telemetry `DELETE`s on `play_sessions` and `events` are scoped with `isNull(userId)`.
  - **Safety abort checks (run in both dry-run and `--execute`)**:
    1. Abort if any row in `games` has an `id` or `slug` in the fixture allowlist with `studio_id !== 'kinetic-fixture'` (protects any real studio that reused a slug).
    2. Abort if any row in `games` has `studio_id = 'kinetic-fixture'` whose `(id, slug)` is **not** in the 9-game allowlist.
    3. Abort if `ListObjectsV2Command({ Bucket, Prefix: 'games/sample/demo/' })` returns any key outside the 4-key allowlist (or `IsTruncated === true`).
    4. Abort if any blocking dependent table (all non-telemetry FKs referencing `games` or `studios`, including `revenue_allocations.studio_id`) has count > 0.
  - **Execute mode (`--execute`)**:
    1. Verifies S3 targets first, then executes `LOCK TABLE users, games IN ROW EXCLUSIVE MODE` (D29 `users -> games -> events` lock order), Postgres target inspection (`SELECT ... FOR UPDATE` on candidate `games` then `studios`), safety abort checks, anonymous-only telemetry deletes (`play_sessions` and `events` scoped to `user_id IS NULL`, plus `daily_game_stats`), and guarded `games` / `studios` deletes atomically inside **one `db.transaction`**.
    2. `DELETE` predicates require `and(inArray(games.id, ids), eq(games.studioId, 'kinetic-fixture'), ...allowlistedPairs)` and `and(eq(studios.id, 'kinetic-fixture'), eq(studios.refCode, 'kinetic-fixture'))`; verifies deleted row counts match expected counts or throws to roll back the transaction.
    3. Deletes only the present keys from the 4-key S3 allowlist via `DeleteObjectsCommand` and checks `Errors`.
    4. Re-verifies Postgres (0 fixture games, 0 fixture studio, categories present) and S3 (0 keys under `games/sample/demo/`) and prints the post-cleanup summary. Idempotent if re-run.
  - **Never invoked by `infra/deploy.sh` or `docker-compose.prod.yml`**: executed **only** manually by the owner after explicit approval of the dry-run output (see Section 8 Owner-Gated Production Cleanup Runbook).

## 4. Files Touched
- **Create**:
  - `docs/specs/2026-12-05-prod-no-fixtures/SPEC.md`
  - `apps/api/src/catalog/categories.ts`
  - `apps/api/src/catalog/bootstrap-categories.ts`
  - `apps/api/src/catalog/seed-guard.ts`
  - `apps/api/src/catalog/purge-fixtures.ts`
  - `apps/game-edge/src/ensure-bucket.ts`
  - `apps/api/test/fixture-policy.test.ts`
  - `apps/game-edge/test/seed-guard.test.ts`
- **Modify**:
  - `apps/api/src/catalog/fixtures.ts`
  - `apps/api/src/catalog/seed.ts`
  - `apps/api/package.json`
  - `apps/game-edge/src/seed.ts`
  - `apps/game-edge/package.json`
  - `infra/deploy.sh`
  - `scripts/prod-smoke.mjs`
  - `e2e/tests/production.spec.ts`
  - `e2e/tests/deployed.spec.ts`
  - `e2e/game-edge-env.ts`
  - `.env.example` (commented `GP_SEED_FIXTURES` documentation only; never touch `.env*` secrets)
  - `README.md`
  - `DECISIONS.md` (append-only; `D37`)
  - `CHANGELOG.md` (≤3-line entry at `neon-ship`)
- **Deliberately untouched (`MUST NOT TOUCH`)**:
  - `packages/db/migrations/**` (existing applied migrations, and no new DB migrations)
  - `pnpm-lock.yaml`
  - `design/stitch/**`
  - `infra/certs/**`
  - `.env`, `.env.production`, `.env.local` (all real env files)
  - `.github/workflows/release.yml`, `.github/workflows/ci.yml`
  - `infra/docker-compose.prod.yml`, `infra/docker-compose.dev.yml`, `Dockerfile.server`
  - `apps/web/public/catalog-art/**` (still used by dev, `pnpm e2e`, `pnpm visual`, and `pnpm e2e --project=perf`)

## 5. Risks Ranked (high → low)
1. **Accidental deletion of real production data during manual cleanup**. *Mitigation*: `purge-fixtures.ts` defaults to read-only dry-run, requires explicit `--execute`, matches strictly on the exact 9 `(id, slug)` pairs + `studio_id = 'kinetic-fixture'` and exact 4 S3 keys under `games/sample/demo/`, aborts closed on any unexpected collision or extra S3 key, preserves all 7 `categories` and `S3_BUCKET`, is tested locally in `apps/api/test/fixture-policy.test.ts`, and is gated behind owner review of dry-run output.
2. **Breaking Studio game creation or build uploads on a fresh production stack after removing `seed.ts`**. *Mitigation*: split out idempotent `bootstrap-categories.ts` (7 canonical `categories`) and `ensure-bucket.ts` (`S3_BUCKET` creation with zero objects) and run both on every `infra/deploy.sh` deploy; proven end-to-end by fixture-free `pnpm prod:smoke` and `pnpm release:smoke` creating a game in category `action` and uploading an 11 MB ZIP.
3. **Chicken-and-egg rollback on `deployed.spec.ts` when deploying this PR before manual cleanup**. *Mitigation*: `deployed.spec.ts` neither requires `/game/neon-drift-2099` to exist nor asserts it is `404`; it verifies `/api/health`, `/.well-known/jwks.json`, `/sdk/v1.js`, SSR pages (`/`, `/browse`, `/docs/sdk`, `/login`), and separate game-edge origin health (`https://g-health.demotevi.space/health`), passing before cleanup, after cleanup, and once real games are published.
4. **Next.js ISR 60-second cache on `/` (`apps/web/app/[locale]/(portal)/page.tsx:10`) causing flakiness in `production.spec.ts`**. *Mitigation*: `production.spec.ts` visits `/` *before* publishing `production-smoke` to assert the empty-catalog state, then after QA approval checks `/browse` (uncached `revalidate: false` at `apps/web/app/[locale]/(portal)/browse/page.tsx:39`) and `/game/production-smoke` (uncached first visit).
5. **Regressing local dev, `pnpm e2e`, `pnpm visual`, or `pnpm e2e --project=perf`**. *Mitigation*: `GP_SEED_FIXTURES` guard only blocks when `NODE_ENV === 'production'` without `GP_SEED_FIXTURES=true`; local dev and `e2e/playwright.config.ts` keep working, `e2e/game-edge-env.ts` explicitly sets `GP_SEED_FIXTURES: 'true'`, and `scripts/prod-smoke.mjs --perf` passes `-e GP_SEED_FIXTURES=true` for Lighthouse benchmarking on its ephemeral loopback stack.

## 6. Test Plan & Focused Toolsets
- **`<TEST_CMD>`**: `pnpm check` (lint + typecheck + Vitest unit/integration tests across all workspaces).
- **New automated tests proving production config does not seed**:
  - `apps/api/test/fixture-policy.test.ts`:
    - `assertFixtureSeedAllowed` rejects `NODE_ENV=production` when `GP_SEED_FIXTURES` is unset or non-`'true'`, and allows when `NODE_ENV=production` with `GP_SEED_FIXTURES=true` or when `NODE_ENV !== 'production'` (unless `GP_SEED_FIXTURES=false`).
    - Spawning `apps/api/src/catalog/seed.ts` with `NODE_ENV=production` (and `GP_SEED_FIXTURES` unset) exits non-zero and inserts no rows.
    - `bootstrapCategories` inserts the 7 canonical categories idempotently and inserts 0 `studios` and 0 `games`.
    - `purgeFixtures` dry-run reports exact fixture games, studio, dependent counts, and S3 keys with 0 mutations; `--execute` deletes only fixture rows and the 4 `games/sample/demo/*` S3 keys while preserving `categories`, real studios/games, and non-fixture S3 keys; re-running is idempotent; safety aborts reject colliding non-fixture games or unexpected S3 keys under `games/sample/demo/`.
  - `apps/game-edge/test/seed-guard.test.ts`:
    - `apps/game-edge/src/seed.ts` refuses to run when `NODE_ENV=production` without `GP_SEED_FIXTURES=true` (exits non-zero, writes 0 objects).
    - `ensureBucket` creates a missing bucket on `404`, is a no-op when bucket already exists, propagates non-404 errors, and writes 0 objects.
  - `scripts/prod-smoke.mjs` (`verifyNoProdFixtureSeeding` + container runtime assertions in both `pnpm prod:smoke` and `pnpm release:smoke`):
    - Rendered `infra/docker-compose.prod.yml` JSON has `migrate` running `drizzle-kit migrate` only and no `GP_SEED_FIXTURES` anywhere.
    - `infra/deploy.sh` runs `bootstrap-categories.ts` and `ensure-bucket.ts`, never `seed.ts`.
    - Live production Compose `api` and `game-edge` containers refuse `seed.ts` under default production env, and start with 0 `games`, 0 `studios`, 7 `categories`, and an empty `S3_BUCKET`.
- **Full verification suite**:
  - `bash -n infra/deploy.sh`
  - `pnpm exec eslint scripts/prod-smoke.mjs`
  - `pnpm check`
  - `pnpm e2e` (verifies dev/E2E seeded tests still pass unchanged)
  - `pnpm prod:smoke` (fixture-free production stack + full Studio → QA → publish → play on `g-production-smoke.games.local.test`)
  - `pnpm release:smoke` (rehearses `infra/deploy.sh` initial deploy, automatic rollback, replacement, explicit rollback + fixture-free production browser smoke)
  - Optional sanity check (if local Chromium + time permit): `pnpm e2e --project=perf` (verifies Lighthouse `--perf` explicit `GP_SEED_FIXTURES=true` path still works).
- **Focused toolsets**: local CLI, Docker Compose, Vitest, and headless Playwright only. No live browser MCP, no SSH to VPS, no production DB access, no GitHub secrets/variables, no Cloudflare calls.

## 7. What We Will NOT Do
- No modifications to existing applied migrations (`packages/db/migrations/**`) and no new DB migrations.
- No modifications to `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, real `.env*` files, `.github/workflows/release.yml`, `.github/workflows/ci.yml`, `infra/docker-compose.prod.yml`, `infra/docker-compose.dev.yml`, or `Dockerfile.server`.
- No removal of `apps/web/public/catalog-art/**` or Stitch fixtures from local dev, `pnpm e2e`, `pnpm visual`, or `pnpm e2e --project=perf`.
- No automatic execution of `purge-fixtures.ts` inside `infra/deploy.sh`, `docker-compose.prod.yml`, or `.github/workflows/release.yml`.
- No SSH to the VPS, no production database/S3 mutation during implementation, no GitHub secrets/variables changes, and no Cloudflare DNS/rule changes.

## 8. Execution Mode & Slices
Two sequential slices via `neon-slice` on worktree/branch `prod-no-fixtures` (disjoint file ownership; S2 depends on S1):

| Slice | Owns | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|
| **S1** | `apps/api/src/catalog/categories.ts`, `apps/api/src/catalog/bootstrap-categories.ts`, `apps/api/src/catalog/seed-guard.ts`, `apps/api/src/catalog/purge-fixtures.ts`, `apps/api/src/catalog/fixtures.ts`, `apps/api/src/catalog/seed.ts`, `apps/api/package.json`, `apps/api/test/fixture-policy.test.ts`, `apps/game-edge/src/ensure-bucket.ts`, `apps/game-edge/src/seed.ts`, `apps/game-edge/package.json`, `apps/game-edge/test/seed-guard.test.ts` | `infra/**`, `scripts/**`, `e2e/**`, `README.md`, `.env*`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `.github/**`, `Dockerfile.server` | `pnpm check` and `pnpm e2e` pass with pasted real output; unit/integration tests prove `NODE_ENV=production` refuses both seed scripts by default, `bootstrap-categories.ts` and `ensure-bucket.ts` are idempotent and create zero demo data, and `purge-fixtures.ts` dry-run / `--execute` / safety-abort / idempotency tests all pass |
| **S2** | `infra/deploy.sh`, `scripts/prod-smoke.mjs`, `e2e/tests/production.spec.ts`, `e2e/tests/deployed.spec.ts`, `e2e/game-edge-env.ts`, `.env.example`, `README.md` | S1 files (`apps/**`), `packages/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, real `.env*` files, `infra/docker-compose.*.yml`, `Dockerfile.server`, `.github/**` | `bash -n infra/deploy.sh`, `pnpm exec eslint scripts/prod-smoke.mjs`, `pnpm check`, `pnpm e2e`, `pnpm prod:smoke`, and `pnpm release:smoke` all pass locally with pasted real output; `prod:smoke` and `release:smoke` assert production containers refuse seeding and start with 0 games, 0 studios, 7 categories, and empty `S3_BUCKET`, then complete full Studio upload → QA publish → play on `g-production-smoke.games.local.test`; `deployed.spec.ts` passes typecheck/lint with zero fixture references |

### Implementation & Verification Command Runbook
- **Slice S1**: `Use neon-slice to execute Slice S1 from docs/specs/2026-12-05-prod-no-fixtures/SPEC.md (verify with pnpm check && pnpm e2e).`
- **Slice S2**: `Use neon-slice to execute Slice S2 from docs/specs/2026-12-05-prod-no-fixtures/SPEC.md (verify with bash -n infra/deploy.sh && pnpm exec eslint scripts/prod-smoke.mjs && pnpm check && pnpm e2e && pnpm prod:smoke && pnpm release:smoke).`
- **Review (fresh thread, `Gemini 4 Neon · HIGH`, or allowlisted fallback)**: `Use neon-review to audit the combined diff against docs/specs/2026-12-05-prod-no-fixtures/SPEC.md and DECISIONS.md (verify with bash -n infra/deploy.sh && pnpm check && pnpm e2e && pnpm prod:smoke && pnpm release:smoke).`
- **Fix (if Severity 1–2 > 0, then re-run `neon-review` in a fresh thread)**: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-05-prod-no-fixtures/SPEC.md (test-first, verify with bash -n infra/deploy.sh && pnpm check && pnpm e2e && pnpm prod:smoke && pnpm release:smoke).`
- **Escalate (if 2 consecutive identical failures / oscillation or >3 review/fix rounds)**: stop patching, re-check `docs/specs/2026-12-05-prod-no-fixtures/SPEC.md`, and run `/boost Fix <bug summary> at <file:line>; repro: <repro>; verify with pnpm check && pnpm prod:smoke && pnpm release:smoke` (or `neon-handoff` + `neon-plan` after 3 rounds).
- **Ship (when Severity 1–2 = 0)**: `Use neon-ship to filter temporary files, update CHANGELOG.md, and open a Draft PR.`
- **Merge & Cleanup (owner-gated, after PR ready)**: `Use neon-merge to merge into main, sync local, and clean up the worktree.`

### Owner-Gated Production Cleanup Runbook (Manual — NOT Part of Deploy)
Run **only after** this PR is merged and deployed to production (`https://play.demover.site`) and **only with explicit owner approval**. Do **not** run `purge-fixtures` between `00:00` and `00:10` UTC (the daily stats rollup can deadlock it; it fails closed with nothing deleted). If a `40P01` deadlock occurs, simply re-run the command.

1. **Confirm active release SHA on VPS** (as `deploy` user, never touching `/opt/tami` or `/opt/saltline`):
   ```bash
   SHA=$(sed -n '1p' /opt/gp/release-state)
   echo "Active release: $SHA"
   ```
2. **Run dry-run first (read-only)** inside the active `api` container:
   ```bash
   GP_ENV_FILE=/opt/gp/.env.production \
   GP_TLS_DIR=/opt/gp/certs \
   GP_WEB_IMAGE="ghcr.io/thapld/game-platform-web:sha-$SHA" \
   GP_SERVER_IMAGE="ghcr.io/thapld/game-platform-server:sha-$SHA" \
   docker compose --project-name gp --env-file /opt/gp/.env.production \
     -f "/opt/gp/releases/$SHA/docker-compose.prod.yml" \
     exec -T api ./node_modules/.bin/tsx src/catalog/purge-fixtures.ts --dry-run
   ```
3. **Owner approval gate**: review the dry-run output and confirm:
   - Matched games are strictly a subset of the 9 Stitch fixture games under `studio_id = 'kinetic-fixture'` (no real studio games listed, 0 safety warnings).
   - Matched studio is strictly `kinetic-fixture` (`Studio Kinetic`).
   - Dependent cascade counts contain no unexpected real player/revenue data.
   - Matched S3 keys are strictly a subset of the 4 `games/sample/demo/*` keys.
   - All 7 canonical `categories` are marked preserved.
4. **Execute cleanup (only after owner explicitly approves Step 3)**:
   ```bash
   GP_ENV_FILE=/opt/gp/.env.production \
   GP_TLS_DIR=/opt/gp/certs \
   GP_WEB_IMAGE="ghcr.io/thapld/game-platform-web:sha-$SHA" \
   GP_SERVER_IMAGE="ghcr.io/thapld/game-platform-server:sha-$SHA" \
   docker compose --project-name gp --env-file /opt/gp/.env.production \
     -f "/opt/gp/releases/$SHA/docker-compose.prod.yml" \
     exec -T api ./node_modules/.bin/tsx src/catalog/purge-fixtures.ts --execute
   ```
5. **Post-cleanup verification**:
   - Re-run `--dry-run` and confirm `0` matched fixture games, `0` matched fixture studio, `0` matched S3 objects, and `7` canonical categories preserved.
   - Wait >60s (Next.js ISR `revalidate = 60` on `/`) or check `https://play.demover.site/browse` and `https://play.demover.site/game/neon-drift-2099` (`404`).
   - Run `E2E_BASE_URL=https://play.demover.site pnpm e2e --project=deployed` to confirm production smoke is green with zero demo fixtures.
