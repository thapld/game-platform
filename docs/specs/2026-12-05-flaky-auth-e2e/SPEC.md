# SPEC: Fix flaky no-JS auth form submission E2E test (`e2e/tests/auth.spec.ts:82`)

> Status: **Ready for approval (planning complete; no `DECISIONS.md` entry required)**. Addresses CI run `47475886670` (commit `3ccdb2c`, attempt 1) failure in `[smoke-readonly] › tests/auth.spec.ts:82:1`.

## 1. Goal
Eliminate the navigation race in `e2e/tests/auth.spec.ts:82-103` (`login and register forms never leak credentials into the URL when submitted with JS disabled`) so the test deterministically waits for each native `POST` form submission navigation to complete before asserting on the submitted request and post-submit URL, without adding retries, longer timeouts, skips, or loosened assertions.

## 2. Root Cause & Evidence

### Root cause
`e2e/tests/auth.spec.ts:82-103` submits `/login` and `/register` sequentially on the same `page` with `javaScriptEnabled: false`, using `page.waitForLoadState('load')` paired with `HTMLFormElement.submit()`:

```ts
// e2e/tests/auth.spec.ts:86-99
for (const route of ['/login', '/register']) {
  await page.goto(route);
  const form = page.locator('form');
  await expect(form).toHaveAttribute('method', /post/i);
  if (route === '/register') await page.getByLabel('Display name').fill('NoJS Player');
  await page.getByLabel('Email', { exact: true }).fill('nojs@example.test');
  await page.getByLabel('Password', { exact: true }).fill('super-secret-password-123');
  await Promise.all([
    page.waitForLoadState('load'),
    form.evaluate((el) => (el as HTMLFormElement).submit()),
  ]);
  expect(page.url()).not.toContain('password');
  expect(page.url()).not.toContain('super-secret-password-123');
}
```

1. **No-op `waitForLoadState('load')`**: `await page.goto(route)` (`:87`) already waited for the document's `'load'` lifecycle state. In Playwright (`playwright-core` `Frame.waitForLoadState`), when `'load'` is already present in `_firedLifecycleEvents`, `page.waitForLoadState('load')` returns immediately (~0 ms) instead of waiting for a new navigation.
2. **Asynchronous native form submission**: `HTMLFormElement.prototype.submit()` (`:95`) schedules an asynchronous top-level `POST` navigation to `form.action` (`/api/auth/sign-in/email` on `/login`, `/api/auth/sign-up/email` on `/register`, per `apps/web/app/[locale]/(auth)/auth-screen.tsx:176-179,239`) and returns `undefined` synchronously.
3. **Two-navigation race on iteration 2 (`/register`)**: Because `Promise.all` (`:93-96`) resolves immediately while `POST http://localhost:3100/api/auth/sign-in/email` is still in flight (proxied via `apps/web/next.config.ts:40` to Fastify `apps/api/src/auth/routes.ts:46-66` and Better Auth `apps/api/src/auth/auth.ts`), the loop immediately calls `await page.goto('/register')` (`:87`) on the same main frame. Both navigations race in Chromium / Playwright's `Frame.gotoImpl`:
   - If the in-flight `POST /api/auth/sign-in/email` commits or supersedes `GET /register` before CDP `Page.navigate` returns, Chromium aborts `Page.navigate` with **`page.goto: net::ERR_ABORTED at http://localhost:3100/register`** (CI failure).
   - If CDP `Page.navigate` returns a `newDocumentId` and `POST /api/auth/sign-in/email` emits `InternalNavigation` before `/register` commits, Playwright throws **`page.goto: Navigation to "http://localhost:3100/register" is interrupted by another navigation to "http://localhost:3100/api/auth/sign-in/email"`** (local reproduction).
4. **Secondary test-effectiveness bug**: Because `Promise.all` resolves before the `POST` commits, `expect(page.url())` (`:97-98`) usually inspects the stale pre-submit URL (`/login` or `/register`) instead of the post-submit URL, and `context.close()` (`:101`) frequently aborts iteration 2's in-flight `POST /api/auth/sign-up/email`.

### Verified evidence
- **CI run `47475886670` (attempt 1, `main` commit `3ccdb2c`)**: `gh run view 47475886670 -R thapld/game-platform --attempt 1 --log-failed` shows `[smoke-readonly] › tests/auth.spec.ts:82:1` failing at `e2e/tests/auth.spec.ts:87` with `Error: page.goto: net::ERR_ABORTED at http://localhost:3100/register` right after `[WebServer] ... WARN [Better Auth]: User not found` (from iteration 1's `POST /api/auth/sign-in/email` for `nojs@example.test`). Attempt 2 of the same commit passed.
- **PR #3 CI history check**: `gh run view 47308282898 -R thapld/game-platform --log-failed` (Merge PR #3 `feat/v1.1-wave2` on `main`) was **not** this test — it failed earlier in `Run pnpm check` (`apps/api/test/studio.test.ts:18` timed out at 5000ms), never reaching `pnpm e2e`.
- **Local reproduction (30 iterations, 2 workers matching CI)**: Running `node scripts/e2e.mjs tests/auth.spec.ts:82 --project=smoke-readonly --repeat-each=30 --workers=2` failed **7 / 30** times (23 passed, 7 failed; repeats 11, 12, 13, 14, 16, 26, 29), every single one at `e2e/tests/auth.spec.ts:87` with:
  `Error: page.goto: Navigation to "http://localhost:3100/register" is interrupted by another navigation to "http://localhost:3100/api/auth/sign-in/email"`.
- **Ruled out non-causes**:
  - Cold Next.js start / `webServer` readiness: `auth.spec.ts:3` already warmed `/register` and `/login` before `:82`, and local repeats 11–29 failed on a warm server.
  - Redirects / JS / middleware on `/login` & `/register`: `apps/web/proxy.ts:1-6` + `apps/web/i18n/routing.ts:3-8` (`localePrefix: 'as-needed'`, `localeDetection: false`) rewrite internally with HTTP 200; `apps/web/app/[locale]/(auth)/login/page.tsx:1-11` and `register/page.tsx:1-11` render `AuthScreen` directly with no redirects or `<meta http-equiv="refresh">`; `apps/web/app/[locale]/(portal)/shell.tsx:41` bypasses the portal shell for auth routes.
  - Other tests in `e2e/`: `grep -rnE 'waitForLoadState|waitForNavigation|waitForURL|\.submit\(|javaScriptEnabled' e2e/` confirms `e2e/tests/auth.spec.ts:94-95` is the only occurrence in `e2e/`.

## 3. Codebase Map & Top 3 Riskiest Files
```
e2e/tests/auth.spec.ts                           Auth E2E suite; lines 82-103 hold the flaky no-JS form test
e2e/playwright.config.ts                         Playwright projects (smoke-readonly, smoke-wave-a, smoke, visual) & webServers
e2e/support/wave.ts                              Fixture login helper (shows existing Better Auth 429 handling)
scripts/e2e.mjs                                  CLI wrapper invoking Playwright for pnpm e2e
apps/web/app/[locale]/(auth)/auth-screen.tsx     Shared login/register client component rendering <form method="post" action={formAction}>
apps/web/app/[locale]/(auth)/login/page.tsx      SSR route wrapper for /login (read-only context)
apps/web/app/[locale]/(auth)/register/page.tsx   SSR route wrapper for /register (read-only context)
apps/web/next.config.ts                          Next.js /api/auth/:path* rewrite to Fastify API (read-only context)
apps/api/src/auth/routes.ts                      Fastify form-urlencoded parser & Better Auth /api/auth/* bridge (read-only context)
apps/api/src/auth/auth.ts                        Better Auth config: age-13 before-hook & rateLimit { enabled: true } (read-only context)
```

Top 3 riskiest files (1-based line numbers):
1. `e2e/tests/auth.spec.ts:82-103`: contains the buggy `Promise.all([page.waitForLoadState('load'), form.evaluate(...)])` at `:93-96` and pre-submit URL checks at `:97-98`. Must synchronize on the actual form-submission navigation and strengthen (never loosen) the assertions.
2. `apps/web/app/[locale]/(auth)/auth-screen.tsx:54,176-179,239,263`: defines the SSR `<form method="post" action={formAction}>` and `disabled={!hydrated || ...}` submit button when JS is disabled; the test's expected `action` values (`/api/auth/sign-in/email`, `/api/auth/sign-up/email`) and programmatic `form.submit()` depend on this contract (kept read-only here).
3. `apps/api/src/auth/auth.ts:58-67,114`: enforces `AGE_CONFIRMATION_REQUIRED` (HTTP 400 on `/sign-up/email` without `ageConfirmed`) and Better Auth's default special rate limit (`max: 3` requests per `10s` per `(ip, path)` on `/sign-in*` and `/sign-up*`); `auth.spec.ts` sends 3 total requests to each path across tests at `:3`, `:82`, and `:142`, and repeated runs of `:82` alone receive HTTP 429 after the 3rd attempt — the fix must remain valid across HTTP 400, 401, and 429 document responses.

## 4. Design
Update only the no-JS form submission test in `e2e/tests/auth.spec.ts:82-103`:

1. **Pair each route with its expected form `action`**:
   - `/login` → `/api/auth/sign-in/email`
   - `/register` → `/api/auth/sign-up/email`
   - Assert both `await expect(form).toHaveAttribute('method', /post/i)` and `await expect(form).toHaveAttribute('action', action)` before submitting.
2. **Replace the no-op `page.waitForLoadState('load')` with explicit navigation + request synchronization**:
   ```ts
   const [request] = await Promise.all([
     page.waitForRequest((req) => req.isNavigationRequest() && new URL(req.url()).pathname === action),
     page.waitForURL((url) => url.pathname === action, { waitUntil: 'load' }),
     form.evaluate((el) => (el as HTMLFormElement).submit()),
   ]);
   ```
   - Why this eliminates the race: before `submit()`, `page.url()` is `/login` (or `/register`), so `url.pathname === action` is `false`. Playwright's `Frame.waitForURL` therefore calls `waitForNavigation({ url, waitUntil: 'load' })` and cannot resolve until the new document commits at `action` and fires `'load'`. No in-flight navigation remains when the loop transitions from `/login` to `/register` or closes the context.
   - Why this works against the live server (no mocking): hits the real Next.js rewrite (`apps/web/next.config.ts:40`), Fastify `application/x-www-form-urlencoded` parser (`apps/api/src/auth/routes.ts:46`), and Better Auth handler (`apps/api/src/auth/auth.ts`). Whether Better Auth returns `401` (`User not found`), `400` (`AGE_CONFIRMATION_REQUIRED`), or `429` (rate limit under `--repeat-each=30`), Chromium commits the JSON response as a top-level document at `action` and fires `'load'`.
3. **Assert on both the outgoing navigation request and the post-submit document URL**:
   - `expect(request.method()).toBe('POST');`
   - `expect(request.url()).not.toContain('password');`
   - `expect(request.url()).not.toContain('super-secret-password-123');`
   - `expect(page.url()).not.toContain('password');`
   - `expect(page.url()).not.toContain('super-secret-password-123');`
   - Note: if a regression ever flipped `method` to `get` (even if the attribute check were removed), `new URL(req.url()).pathname === action` still matches immediately so the test fails fast on `request.method()` and leaked query params rather than timing out.

## 5. Files Touched
- **Create**:
  - `docs/specs/2026-12-05-flaky-auth-e2e/SPEC.md` (this spec)
- **Modify**:
  - `e2e/tests/auth.spec.ts` (lines 82–103 only)
  - `CHANGELOG.md` (≤3-line entry at `neon-ship`, if shipped in a PR)
- **MUST NOT TOUCH**:
  - `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `infra/**`, `.github/workflows/release.yml`, `apps/**`, `packages/**`, `e2e/playwright.config.ts`

## 6. Risks Ranked (high → low)
1. **Better Auth per-path rate limit (`max: 3` per `10s`) interacting with `auth.spec.ts` or repeated runs**. *Mitigation*: in a normal `pnpm e2e` run, `auth.spec.ts` makes 3 requests each to `/sign-in/email` and `/sign-up/email` (`count < 3` allows all 3), and `e2e/support/wave.ts:21-27` already handles 429 for downstream `wave-a` fixtures; in `--repeat-each=30` runs of `auth.spec.ts:82`, HTTP 429 still commits the top-level document at `action` with `'load'` and no URL leak. Verify both full `pnpm e2e` and `--repeat-each=30`.
2. **Future server change making no-JS form `POST` return a 303 redirect back to `/login` or `/register`**. *Mitigation*: `apps/api/src/auth/routes.ts:48-66` proxies Better Auth JSON endpoints directly (no HTML redirect); if a future feature adds server-side HTML redirects for no-JS auth, `waitForURL` will fail loudly and prompt updating the expected destination URL rather than silently passing on a stale URL.
3. **E2E suite regression or lint/typecheck breakage in `@gp/e2e`**. *Mitigation*: run `pnpm check` (includes `@gp/e2e` lint + `tsc --noEmit`), full `pnpm e2e`, and a 30-repeat stability run with `--workers=2`.

## 7. Test Plan & Focused Toolsets
- `<TEST_CMD>`: `pnpm check` (lint + typecheck + unit/integration tests across all workspaces, including `@gp/e2e`).
- **Full E2E gate**: `pnpm e2e` (runs `smoke-readonly` → `smoke-wave-a` → `smoke` end-to-end against real Postgres, Redis, RustFS, Mailpit, API, Next.js production server, game-edge, and worker).
- **Stability verification (proving the flake is eliminated)**:
  - `node scripts/e2e.mjs tests/auth.spec.ts:82 --project=smoke-readonly --repeat-each=30 --workers=2` — must pass **30 / 30** (previously failed **7 / 30**).
  - `node scripts/e2e.mjs --project=smoke-readonly --workers=2` — full `smoke-readonly` suite green.
- **Focused toolsets**: local CLI + existing dev Docker stack (`postgres`, `redis`, `rustfs`, `mailpit`) + headless Playwright via `pnpm e2e` / `node scripts/e2e.mjs`; no live browser MCP, no SSH, no production access.

## 8. What We Will NOT Do
- No Playwright `retries`, increased `timeout`, `test.fixme`, `test.skip`, or swallowing `ERR_ABORTED`.
- No loosening of credential-leak assertions or mocking away `/api/auth/*` in this test.
- No changes to `apps/web/**`, `apps/api/**`, `e2e/playwright.config.ts`, Better Auth rate-limit settings, or `infra/**`.
- No changes to `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, or `.github/workflows/release.yml`.
- No SSH, no production access, no `git push` during slice execution.

## 9. Execution Mode & Slices
Single sequential slice executed via `neon-slice` on worktree/branch `flaky-auth-e2e`:

| Slice | Owns | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|
| **S1** | `e2e/tests/auth.spec.ts` (lines 82–103) | `apps/**`, `packages/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `infra/**`, `.github/workflows/**`, `e2e/playwright.config.ts`, `DECISIONS.md` | `e2e/tests/auth.spec.ts:82-103` asserts `method="post"` and expected `action`, waits for both the navigation request and `page.waitForURL((url) => url.pathname === action, { waitUntil: 'load' })` on `form.submit()`, and asserts `request.method() === 'POST'` plus zero leaked credentials in both `request.url()` and post-submit `page.url()`; `pnpm check`, `pnpm e2e`, and `node scripts/e2e.mjs tests/auth.spec.ts:82 --project=smoke-readonly --repeat-each=30 --workers=2` (30/30 passed) all pass locally with pasted real output; `git status --untracked-files=all` shows only expected files |

### Command Runbook
- **Slice S1**: `Use neon-slice to execute Slice S1 from docs/specs/2026-12-05-flaky-auth-e2e/SPEC.md (verify with pnpm check && pnpm e2e && node scripts/e2e.mjs tests/auth.spec.ts:82 --project=smoke-readonly --repeat-each=30 --workers=2).`
- **Review (fresh thread, `Gemini 4 Neon · HIGH`, or allowlisted fallback)**: `Use neon-review to audit the combined diff against docs/specs/2026-12-05-flaky-auth-e2e/SPEC.md and DECISIONS.md (verify with pnpm check && pnpm e2e && node scripts/e2e.mjs tests/auth.spec.ts:82 --project=smoke-readonly --repeat-each=30 --workers=2).`
- **Fix (if Severity 1–2 > 0, then re-run `neon-review` in a fresh thread)**: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-05-flaky-auth-e2e/SPEC.md (test-first, verify with pnpm check && pnpm e2e && node scripts/e2e.mjs tests/auth.spec.ts:82 --project=smoke-readonly --repeat-each=30 --workers=2).`
- **Escalate (if 2 consecutive identical failures / oscillation or >3 review/fix rounds)**: stop patching, re-check `docs/specs/2026-12-05-flaky-auth-e2e/SPEC.md`, and run `/boost Fix <bug summary> at e2e/tests/auth.spec.ts:82; repro: node scripts/e2e.mjs tests/auth.spec.ts:82 --project=smoke-readonly --repeat-each=30 --workers=2; verify with pnpm check && pnpm e2e` (or `neon-handoff` + `neon-plan` after 3 rounds).
- **Ship (when Severity 1–2 = 0)**: `Use neon-ship to filter temporary files, update CHANGELOG.md, and open a Draft PR.`
- **Merge & Cleanup (owner-gated, after PR ready)**: `Use neon-merge to merge into main, sync local, and clean up the worktree.`
