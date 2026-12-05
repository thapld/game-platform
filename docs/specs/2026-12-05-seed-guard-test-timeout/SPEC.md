# SPEC: Fix CI timeout in seed-guard spawn tests (`apps/api/test/fixture-policy.test.ts:83` & `apps/game-edge/test/seed-guard.test.ts:31`)

> Status: **Ready for approval (planning complete; no `DECISIONS.md` entry required — this is implementation and test hardening strictly within D37)**. Addresses CI run `47505984578` (attempt 1, `main` commit `946b177`) failure in `Run pnpm check` → `@gp/api:test` → `test/fixture-policy.test.ts > seed-guard > spawning src/catalog/seed.ts in NODE_ENV=production exits non-zero without touching DB` (`Error: Test timed out in 5000ms`), and proactively hardens the matching spawn test in `apps/game-edge/test/seed-guard.test.ts:31`.

## 1. Goal
Make both fixture seed entrypoints (`apps/api/src/catalog/seed.ts` and `apps/game-edge/src/seed.ts`) evaluate `assertFixtureSeedAllowed(process.env)` **before** loading heavy DB/S3/hosting dependencies via dynamic `import()`, and switch both child-process spawn tests (`apps/api/test/fixture-policy.test.ts:83-98` and `apps/game-edge/test/seed-guard.test.ts:31-46`) from blocking `spawnSync` on Vitest's 5,000 ms default to non-blocking async `execFile` with explicit, evidence-justified timeouts (`10_000 ms` child timeout, `15_000 ms` per-test timeout) and strictly stronger assertions.

## 2. Root Cause & Measurements

### Root cause (three compounding factors)
1. **Static ESM imports load heavy dependency graphs *before* `assertFixtureSeedAllowed` runs**:
   - In `apps/api/src/catalog/seed.ts:1-7`, `assertFixtureSeedAllowed(process.env)` sits at line 7, *after* four static ESM imports: `@gp/db` (`packages/db/src/index.ts` → `drizzle-orm/postgres-js` + `postgres`), `@gp/db/catalog` (`packages/db/src/schema/catalog.ts` → `drizzle-orm/pg-core` + `packages/db/src/schema/auth.ts`), `@gp/db/studio` (`packages/db/src/schema/studio.ts`), and `./fixtures.js` (`apps/api/src/catalog/fixtures.ts` → `./categories.js`). In ESM, every static import is resolved, transpiled on-the-fly by `tsx`, and evaluated before line 7 executes. Loading `@gp/db` + schema + `drizzle-orm` + `postgres` accounts for **~60–65%** of total child wall time when production refuses to seed.
   - `apps/game-edge/src/seed.ts:1-26` has the exact same latent structure: it statically imports `@aws-sdk/client-s3`, `node:fs/promises`, `./config.js` (`@gp/hosting`, `@gp/hosting/preview`, `./proxy.js`), `./ensure-bucket.js`, and `./s3.js` before `if (isMain) { assertFixtureSeedAllowed(process.env); }` at lines 25–26. Those static imports add **~30–45%** overhead before the guard runs.
2. **Inherent `tsx` two-process CLI startup cost amplified by CI `pnpm check` CPU saturation**:
   - Both apps run TypeScript directly via `tsx` (`v4.23.15`, no JS build step; `tsconfig.base.json:7` has `"noEmit": true`, `Dockerfile.server:24` runs `./node_modules/.bin/tsx`). The `tsx` CLI shim (`apps/api/node_modules/.bin/tsx`) invokes `/bin/sh` → parent `node tsx/dist/cli.mjs` (IPC + esbuild service) → child `node` with `--import tsx/preflight.mjs --import tsx/loader.mjs`. Even on a 14-line, zero-import file (`apps/api/src/catalog/seed-guard.ts`), `tsx` has an irreducible local startup floor of **426 ms cold / 329–394 ms warm** (vs `121–126 ms` for bare `node -e ""`).
   - In GitHub Actions CI (`.github/workflows/ci.yml:10,21`, `ubuntu-latest` 4 vCPUs), `pnpm check` (`package.json:11` → `turbo run lint typecheck test`) runs `@gp/api:test`'s 13 Vitest test files in parallel (`import 59.73s` inside `32.17s` wall time in run `47505984578`) concurrently with `@gp/web:typecheck` (`next typegen && tsc --noEmit`) and other workspace tasks. That **~4–6x** CPU contention pushed `apps/api/test/fixture-policy.test.ts:83` to **3,673–4,977 ms** on every single passing CI run since PR #9 (within **23–64 ms** of Vitest's 5,000 ms default timeout) before crossing **6,322 ms** on run `47505984578` attempt 1.
   - `apps/game-edge/test/seed-guard.test.ts:31` already took **1,432–2,508 ms** in those same CI runs (up to half of Vitest's 5,000 ms default despite `@gp/game-edge` having only 3 test files).
3. **Blocking `spawnSync` with no child timeout and no signal/exit-code distinction**:
   - Both `apps/api/test/fixture-policy.test.ts:86` and `apps/game-edge/test/seed-guard.test.ts:34` call `spawnSync(tsxBin, [seedPath], ...)` without a `timeout` option and rely on Vitest's default `5000ms` test timeout.
   - `spawnSync` blocks the Vitest worker's event loop until the child exits (which is why CI reported `6322ms` for a `5000ms` timeout — Vitest's timer could not fire until `spawnSync` returned). Furthermore, `expect(result.status).not.toBe(0)` would treat `status === null` (spawn error or signal kill) as truthy unless caught by the `stderr` check.

### Measured evidence

#### Local measurements (Apple M1 Pro, 10 cores, Node `v26.13.0`, `tsx v4.23.15`, commit `946b177`)

| Command / Case | Cold (`--no-cache`) | Warm (idle, 3–5 runs) | 8-way parallel | 20-way oversubscribed (2x cores) |
|---|---:|---:|---:|---:|
| `node -e ""` (bare Node) | — | 121–126 ms | not measured | not measured |
| `node apps/api/src/catalog/seed-guard.ts` (native TS) | — | 177–292 ms (med 177 ms) | not measured | not measured |
| `node --import tsx/dist/loader.mjs seed-guard.ts` | — | 159–168 ms | not measured | not measured |
| `tsx apps/api/src/catalog/seed-guard.ts` *(0 imports; post-fix proxy)* | 426 ms | 329–394 ms | 409–469 ms | **908–1,135 ms** (med ~1,074 ms) |
| `tsx apps/api/src/catalog/categories.ts` *(0 external imports)* | — | 338–362 ms | not measured | not measured |
| `tsx apps/api/src/catalog/fixtures.ts` *(`@gp/db/catalog` → `drizzle-orm/pg-core`)* | — | 320–728 ms | not measured | not measured |
| `tsx packages/db/src/index.ts` *(`drizzle-orm/postgres-js` + `postgres`)* | — | 831–991 ms | not measured | not measured |
| **`tsx apps/api/src/catalog/seed.ts` (CURRENT)** | **797 ms** | **719–1,490 ms** | **953–1,007 ms** | **2,636–2,863 ms** (med ~2,798 ms) |
| `tsx apps/game-edge/src/proxy.ts` *(0 heavy imports)* | — | 331–365 ms | not measured | not measured |
| `tsx apps/game-edge/src/config.ts` *(`@gp/hosting`)* | — | 429–567 ms | not measured | not measured |
| `tsx apps/game-edge/src/s3.ts` *(`@aws-sdk/client-s3`)* | — | 501–671 ms | not measured | not measured |
| **`tsx apps/game-edge/src/seed.ts` (CURRENT)** | **518 ms** | **458–1,181 ms** | **676–710 ms** | **1,394–1,595 ms** (med ~1,558 ms) |

#### Observed GitHub Actions CI timings (`ubuntu-latest`, Node 24, `Run pnpm check`)

| CI Run ID | Branch / Event | `api` spawn test (`fixture-policy.test.ts:83`) | `game-edge` spawn test (`seed-guard.test.ts:31`) | Result |
|---|---|---:|---:|---|
| `47501649206` | `prod-no-fixtures` (push) | **4,977 ms** | 2,508 ms | pass (23 ms margin) |
| `47501678784` | `prod-no-fixtures` (PR #9) | 4,029 ms | 1,649 ms | pass |
| `47502390602` | `main` (Merge PR #9) | 3,673 ms | 1,912 ms | pass |
| `47505234844` | `flaky-auth-e2e` (push) | 4,614 ms | 1,568 ms | pass |
| `47505250506` | `flaky-auth-e2e` (PR #10) | **4,936 ms** | 2,282 ms | pass (64 ms margin) |
| `47505984578` (att. 1) | `main` (Merge PR #10) | **6,322 ms (TIMEOUT > 5000 ms)** | *(earlier pass)* | **FAIL** |
| `47505984578` (att. 2) | `main` (Merge PR #10) | 3,954 ms | 1,432 ms | pass |

#### Post-fix CI estimate (derived from measured local speedup ratio)
- Removing static heavy imports cuts `apps/api/src/catalog/seed.ts` refusal runtime by **~2.5–2.6x** (from `2,798 ms` → `1,074 ms` under 20-way contention; `~1,000 ms` → `~350 ms` idle) and `apps/game-edge/src/seed.ts` by **~1.45–1.6x** (`1,558 ms` → `1,074 ms` under 20-way contention).
- Applying that measured ratio to CI's observed 3.7–6.3 s (`api`) and 1.4–2.5 s (`game-edge`) gives an estimated post-fix CI wall time of **~1.4–2.5 s** for `api` and **~1.0–1.7 s** for `game-edge`.
- Because `tsx`'s 2-process startup alone still runs **~1.1 s** under 2x local oversubscription and ~1.4–2.5 s under 4-vCPU CI contention (where noisy-neighbor CI spikes can occasionally double latency), pairing the guard-before-imports speedup with an explicit per-test `15_000 ms` Vitest timeout (and `10_000 ms` child timeout on async `execFile`) eliminates both the primary cause (unnecessary heavy module loading) and the tail-latency cliff.

## 3. Codebase Map & Top 3 Riskiest Files
```
apps/api/src/catalog/seed.ts             Catalog fixture CLI entrypoint; static DB/schema/fixtures imports run before guard (lines 1-7)
apps/api/src/catalog/seed-guard.ts       Pure env guard assertFixtureSeedAllowed (0 imports, 14 lines)
apps/api/test/fixture-policy.test.ts     Unit + spawn test for api seed-guard (lines 59-99) and purgeFixtures integration tests
apps/game-edge/src/seed.ts               Game-edge fixture CLI + exported assertFixtureSeedAllowed; static S3/hosting imports before guard (lines 1-26)
apps/game-edge/test/seed-guard.test.ts   Unit + spawn test for game-edge seed-guard (lines 8-47) and ensureBucket tests
apps/api/package.json                    Defines seed:catalog (tsx src/catalog/seed.ts) and Vitest test script (read-only context)
apps/game-edge/package.json              Defines seed (tsx src/seed.ts) and Vitest test script (read-only context)
scripts/prod-smoke.mjs                   Invokes ./node_modules/.bin/tsx src/catalog/seed.ts and src/seed.ts in Docker smoke (MUST NOT TOUCH)
Dockerfile.server                        Production image running ./node_modules/.bin/tsx directly, no JS emit build (read-only context)
.github/workflows/ci.yml                 CI workflow running pnpm check on ubuntu-latest Node 24 (MUST NOT TOUCH)
```

Top 3 riskiest files (1-based line numbers):
1. `apps/api/src/catalog/seed.ts:1-24`: Moving static imports (`@gp/db`, `@gp/db/catalog`, `@gp/db/studio`, `./fixtures.js`) to dynamic `import()` after `assertFixtureSeedAllowed(process.env)` must keep TypeScript types intact (`tsc --noEmit` with `NodeNext`) and preserve identical seeding behavior when `GP_SEED_FIXTURES=true` or non-production (dev / E2E / `--perf`).
2. `apps/game-edge/src/seed.ts:1-53`: Exports `assertFixtureSeedAllowed` (imported by `apps/game-edge/test/seed-guard.test.ts:6`) while also acting as an `isMain` CLI script. Dynamic imports (`@aws-sdk/client-s3`, `node:fs/promises`, `./config.js`, `./ensure-bucket.js`, `./s3.js`) must live strictly inside `if (isMain)` *after* `assertFixtureSeedAllowed(process.env)` so both direct CLI execution and unit-test imports stay fast and preserve the public export and `GP_SEED_FIXTURES=true` behavior.
3. `apps/api/test/fixture-policy.test.ts:83-98` & `apps/game-edge/test/seed-guard.test.ts:31-46`: Converting `spawnSync` to async `execFile` must correctly extract numeric exit codes (`err.code`), signals (`err.signal`), `killed`, and `stderr` across Node 24 (CI) and Node 26 (local), and keep `execFile`'s `timeout` (`10_000 ms`) strictly below Vitest's per-test timeout (`15_000 ms`) so hangs produce clear child-process diagnostics rather than opaque test timeouts.

## 4. Design

### Evaluated alternatives
- **Chosen — Dynamic `import()` after guard in both seed scripts + async `execFile` spawn tests (`10_000 ms` child / `15_000 ms` per-test timeout)**: Fixes the root cause (eliminating ~60–65% of `api` and ~30–45% of `game-edge` work on refusal, also speeding up `scripts/prod-smoke.mjs:163,167`), guarantees no DB/S3/hosting modules are even loaded when production refuses to seed, tests the exact `./node_modules/.bin/tsx` CLI entrypoint used in `package.json` and production containers, unblocks the Vitest worker event loop, and adds headroom for inherent `tsx` startup jitter under CI CPU contention.
- **Rejected — Timeout bump alone**: Leaves 3.7–6.3 s of avoidable `drizzle-orm` / `@aws-sdk/client-s3` loading on every refusal in CI and `prod-smoke.mjs`.
- **Rejected — Spawn `node --import tsx/dist/loader.mjs`**: Diverges from the real `./node_modules/.bin/tsx` invocation used by `apps/api/package.json:10`, `apps/game-edge/package.json:11`, and `scripts/prod-smoke.mjs:163,167`, and couples tests to `tsx`'s internal file path.
- **Rejected — Spawn `node` with a prebuilt JS entry**: `apps/api` and `apps/game-edge` have `"noEmit": true` (`tsconfig.base.json:7`) and run TypeScript directly via `tsx` (`Dockerfile.server:24`); adding a build step solely for two seed tests is disproportionate churn.
- **Rejected — Remove spawn tests and keep only in-process unit tests**: Weakens proof; would no longer verify that the actual `seed.ts` CLI entrypoints invoke `assertFixtureSeedAllowed` before touching DB or S3.

### Exact changes
1. **`apps/api/src/catalog/seed.ts`**:
   - Keep only the lightweight static import `import { assertFixtureSeedAllowed } from './seed-guard.js';` at line 1.
   - Immediately call `assertFixtureSeedAllowed(process.env);`.
   - Load heavy modules only after the guard passes:
     ```ts
     const [
       { connectDatabase, databaseUrl },
       { categories, games },
       { studios },
       { fixtureCategories, fixtureGames },
     ] = await Promise.all([
       import('@gp/db'),
       import('@gp/db/catalog'),
       import('@gp/db/studio'),
       import('./fixtures.js'),
     ]);
     ```
   - Keep the transaction body (`studios`, `categories`, `games` inserts with `.onConflictDoNothing()`, log message, and `finally { await close(); }`) unchanged.
2. **`apps/game-edge/src/seed.ts`**:
   - Keep only lightweight Node built-in static imports (`import { resolve } from 'node:path';`, `import { pathToFileURL } from 'node:url';`) and the exported `assertFixtureSeedAllowed` function at the top.
   - Inside `if (isMain) { ... }`, call `assertFixtureSeedAllowed(process.env);` first, then dynamically import heavy modules:
     ```ts
     const [
       { PutObjectCommand },
       { readFile },
       { edgeConfig },
       { ensureBucket },
       { s3Client },
     ] = await Promise.all([
       import('@aws-sdk/client-s3'),
       import('node:fs/promises'),
       import('./config.js'),
       import('./ensure-bucket.js'),
       import('./s3.js'),
     ]);
     ```
   - Keep bucket creation, file uploads, `__manifest.json`, log message, and `finally { client.destroy(); }` unchanged.
3. **`apps/api/test/fixture-policy.test.ts:11,83-98`** and **`apps/game-edge/test/seed-guard.test.ts:2,31-46`**:
   - Replace `spawnSync` import with `execFile` from `node:child_process`.
   - Run `execFile(tsxBin, [seedPath], { env: { ... }, encoding: 'utf8', timeout: 10_000 }, callback)` wrapped in a small `Promise` returning `{ code: number | null; signal: NodeJS.Signals | null; killed: boolean; stderr: string }`.
   - Pass explicit per-test Vitest timeout `15_000` (third argument to `test(name, async () => { ... }, 15_000)` — scoped strictly to these two child-process spawn tests, not globally).
   - Strengthen assertions without altering what is proven:
     - `expect(result.killed).toBe(false);`
     - `expect(result.signal).toBeNull();`
     - `expect(result.code).toBe(1);` (strictly stronger than `not.toBe(0)`, catching `null` / `ENOENT`)
     - `expect(result.stderr).toContain('GP_SEED_FIXTURES=true');`
     - `expect(result.stderr).not.toContain('ECONNREFUSED');` (explicitly proves the unreachable `127.0.0.1:1` DB/S3 endpoint was never dialed)
   - Keep all existing in-process `assertFixtureSeedAllowed` unit tests untouched.

## 5. Files Touched
- **Create**:
  - `docs/specs/2026-12-05-seed-guard-test-timeout/SPEC.md` (this spec)
- **Modify**:
  - `apps/api/src/catalog/seed.ts`
  - `apps/api/test/fixture-policy.test.ts` (line 11 and lines 83–98 only)
  - `apps/game-edge/src/seed.ts`
  - `apps/game-edge/test/seed-guard.test.ts` (line 2 and lines 31–46 only)
  - `CHANGELOG.md` (≤3-line entry at `neon-ship`, if shipped in a PR)
- **MUST NOT TOUCH**:
  - `infra/**`, `scripts/**`, `e2e/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `.env*`, `.github/workflows/**`, `infra/certs/**`, `DECISIONS.md`, `packages/**`, `apps/web/**`, `apps/worker/**`.

## 6. Risks Ranked (high → low)
1. **Dynamic `import()` typo or ESM specifier mismatch breaking allowed seeding (`GP_SEED_FIXTURES=true` / dev / E2E)**: *Mitigation*: `pnpm check` runs `tsc --noEmit` (`NodeNext`) across all workspaces catching bad specifiers/types at compile time; additionally, during Slice S1 verification, run both `seed.ts` scripts once with `NODE_ENV=production GP_SEED_FIXTURES=true` against the unreachable loopback `127.0.0.1:1` DB/S3 URLs to confirm they pass the guard, resolve all dynamic imports cleanly, and fail only at DB/S3 connection (`ECONNREFUSED`) rather than module resolution.
2. **Subtle `execFile` error-shape difference across Node 24 (CI) vs Node 26 (local)**: *Mitigation*: In Node's `child_process.execFile`, non-zero child exits always pass an `ExecFileException` with numeric `code`, `signal: null`, `killed: false`, and full `stderr` string on both Node 24 and 26; defensively normalize `typeof err.code === 'number' ? err.code : null` so `ENOENT` or other string error codes fail loudly on `expect(result.code).toBe(1)`.
3. **CI noisy-neighbor spike exceeding `10_000 ms` child timeout**: *Mitigation*: Post-fix refusal removes all heavy DB/S3 imports (~2.5x faster in `api`, ~1.5x faster in `game-edge`), cutting estimated CI time to ~1.0–2.5 s; `10_000 ms` child timeout gives 4–10x headroom while still failing cleanly before Vitest's `15_000 ms` per-test timeout.

## 7. Test Plan & Focused Toolsets
- `<TEST_CMD>`: `pnpm check` (runs `turbo run lint typecheck test` across all workspaces, including `@gp/api` and `@gp/game-edge`).
- **Before/after timing check**: Measure `tsx apps/api/src/catalog/seed.ts` and `tsx apps/game-edge/src/seed.ts` cold (`--no-cache`) and warm locally under `NODE_ENV=production` to confirm runtime drops to ~330–430 ms idle (matching bare `tsx seed-guard.ts`).
- **Allowed-path dynamic import verification (non-destructive, touches no real DB/S3)**:
  - Run `env NODE_ENV=production GP_SEED_FIXTURES=true DATABASE_URL=postgres://invalid:invalid@127.0.0.1:1/unreachable ./apps/api/node_modules/.bin/tsx apps/api/src/catalog/seed.ts` and confirm it passes the guard, loads all dynamic imports without module/syntax errors, and fails with `ECONNREFUSED` on `127.0.0.1:1`.
  - Run `env NODE_ENV=production GP_SEED_FIXTURES=true S3_ENDPOINT=http://127.0.0.1:1 ./apps/game-edge/node_modules/.bin/tsx apps/game-edge/src/seed.ts` and confirm it passes the guard, loads all dynamic imports without module/syntax errors, and fails with `ECONNREFUSED` on `127.0.0.1:1`.
- **Stability verification (repeated Vitest runs + parallel CPU contention)** *(Note: Vitest v4.1.12 has no `--repeat-each` CLI flag, so repeated runs use a shell loop plus concurrent Vitest workers)*:
  - Sequential 10x repeat (must pass 10/10 with sub-second per-test durations):
    ```sh
    for i in $(seq 1 10); do
      pnpm --filter @gp/api exec vitest run test/fixture-policy.test.ts -t "spawning src/catalog/seed.ts" &&
      pnpm --filter @gp/game-edge exec vitest run test/seed-guard.test.ts -t "spawning src/seed.ts" || exit 1
    done
    ```
  - Concurrent CPU-load stability run (6 parallel Vitest runs — 3 `@gp/api` + 3 `@gp/game-edge` — simulating CI CPU contention, must pass 6/6):
    ```sh
    pids=()
    for i in 1 2 3; do
      pnpm --filter @gp/api exec vitest run test/fixture-policy.test.ts -t "spawning src/catalog/seed.ts" & pids+=($!)
      pnpm --filter @gp/game-edge exec vitest run test/seed-guard.test.ts -t "spawning src/seed.ts" & pids+=($!)
    done
    for pid in "${pids[@]}"; do wait "$pid" || exit 1; done
    ```
- **Focused toolsets**: Local CLI (`pnpm`, `vitest`, `tsx`) only; no browser MCP, no Playwright/E2E edits, no SSH, no production access.

## 8. What We Will NOT Do
- No global Vitest `testTimeout` bump or retry configuration (`--retry`).
- No skipping, loosening, or removing the child-process spawn tests (production refusal without touching DB or S3 remains proven end-to-end via `./node_modules/.bin/tsx`).
- No changes to `infra/**`, `scripts/**`, `e2e/**`, `.github/workflows/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, or `DECISIONS.md`.
- No new build step for `apps/api` or `apps/game-edge`, no new dependencies, no SSH, no production access, and no `git push` during slice execution.

## 9. Execution Mode & Slices
Single sequential slice executed via `neon-slice` on worktree/branch `seed-guard-test-timeout`:

| Slice | Owns | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|
| **S1** | `apps/api/src/catalog/seed.ts`, `apps/api/test/fixture-policy.test.ts` (lines 11, 83–98), `apps/game-edge/src/seed.ts`, `apps/game-edge/test/seed-guard.test.ts` (lines 2, 31–46) | `infra/**`, `scripts/**`, `e2e/**`, `packages/**`, `apps/web/**`, `apps/worker/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `.github/workflows/**`, `DECISIONS.md` | Both `seed.ts` scripts run `assertFixtureSeedAllowed(process.env)` before dynamically importing DB/S3/hosting modules; both spawn tests use non-blocking async `execFile` with `10_000 ms` child timeout, `15_000 ms` per-test Vitest timeout, and assert `killed === false`, `signal === null`, `code === 1`, `stderr` contains `GP_SEED_FIXTURES=true`, and `stderr` does not contain `ECONNREFUSED`; `pnpm check`, the 10x sequential Vitest repeat, the 6-way concurrent CPU-load Vitest run, and the `GP_SEED_FIXTURES=true` dynamic-import check all pass with pasted real output; `git status --untracked-files=all` contains only allowed files |

### Command Runbook
- **Slice S1**: `Use neon-slice to execute Slice S1 from docs/specs/2026-12-05-seed-guard-test-timeout/SPEC.md (verify with pnpm check, the 10x sequential Vitest repeat, the 6-way concurrent Vitest run, and the GP_SEED_FIXTURES=true dynamic-import check).`
- **Review (fresh thread, `Gemini 4 Neon · HIGH`, or allowlisted fallback)**: `Use neon-review to audit the combined diff against docs/specs/2026-12-05-seed-guard-test-timeout/SPEC.md and DECISIONS.md (verify with pnpm check and the stability runs in Section 7).`
- **Fix (if Severity 1–2 > 0, then re-run `neon-review` in a fresh thread)**: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-05-seed-guard-test-timeout/SPEC.md (test-first, verify with pnpm check and the stability runs in Section 7).`
- **Escalate (if 2 consecutive identical failures / oscillation or >3 review/fix rounds)**: stop patching, re-check `docs/specs/2026-12-05-seed-guard-test-timeout/SPEC.md`, and run `/boost Fix seed-guard spawn timeout at apps/api/test/fixture-policy.test.ts:83 and apps/game-edge/test/seed-guard.test.ts:31; verify with pnpm check` (or `neon-handoff` + `neon-plan` after 3 rounds).
- **Ship (when Severity 1–2 = 0)**: `Use neon-ship to filter temporary files, update CHANGELOG.md, and open a Draft PR.`
- **Merge & Cleanup (owner-gated, after PR ready)**: `Use neon-merge to merge into main, sync local, and clean up the worktree.`
