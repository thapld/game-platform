# SPEC: PR #7 & PR #8 Infrastructure Review Follow-ups

> Status: **Ready for approval (planning complete)**. Covers the 9 Severity 3 follow-ups from PR #7 (per-host Origin TLS, 7 items) and PR #8 (VPS Postgres seccomp & deploy diagnostics, 2 items), verified against `main` commit `2ebdeeb` (post-PR #9). Builds on `DECISIONS.md` D35 and D36 without changing production topology or architecture.

## 1. Goal

Resolve the 8 still-valid Severity 3 hardening and test-coverage follow-ups from PR #7 and PR #8 — aligning `.env` parsing in `infra/bootstrap-vps.sh` and `infra/deploy.sh` with Docker Compose, separating OpenSSL/cert/key failure modes in `infra/bootstrap-vps.sh`, guarding `infra/deploy.sh`'s `while read` loop with `</dev/null`, and adding tight negative/diagnostic assertions (exact exit codes, stderr messages, TLS error codes, Caddy guard 403/404/SNI-less behavior, and unhealthy-container log output) across `scripts/prod-smoke.mjs` and `e2e/tests/production.spec.ts` — while formally dropping the moot `origin.pem` README upgrade note.

## 2. Codebase Map & Top 3 Riskiest Files

```text
infra/bootstrap-vps.sh        Root VPS bootstrap: env parsing (read_env_value), OpenSSL cert/key/SAN validation, /opt/gp install
infra/deploy.sh               SHA-based VPS release deploy: TLS pre-flight, Compose lifecycle, dump_unhealthy_logs, rollback
infra/Caddyfile               Read-only target for guard/fallback tests: (gp_guard) 200/403, per-host TLS, catch-all 404
infra/docker-compose.prod.yml Read-only reference: 9 prod services; postgres seccomp:unconfined (D36)
scripts/prod-smoke.mjs        Local Docker rehearsal driving pnpm prod:smoke and pnpm release:smoke (--release)
e2e/tests/production.spec.ts  Playwright prod smoke: per-host SNI cert pinning, fixture-free boot, upload/QA/play flow
README.md                     Operator docs (Production packaging & Releases); unchanged (Item #7 dropped)
.github/workflows/release.yml Read-only constraint (MUST NOT TOUCH): tars only deploy.sh, docker-compose.prod.yml, Caddyfile
```

Top 3 riskiest files (base `main` `2ebdeeb`, 1-based lines):
1. `infra/deploy.sh:43-49, 69-86`: `.github/workflows/release.yml:117` tars only `deploy.sh`, `docker-compose.prod.yml`, and `Caddyfile` to the VPS, so `deploy.sh` must remain 100% self-contained (never sourcing an external helper file) and Bash 3.2/4.2-compatible; `read_env_value` must never `source`/`eval` the env file, and `dump_unhealthy_logs` (`:69-86`) must never swallow rollback or leak secrets.
2. `infra/bootstrap-vps.sh:30-48, 75-87`: runs on CentOS 7.9 (Bash 4.2, OpenSSL 1.0.2k) in production and macOS/Ubuntu (Bash 3.2/5, OpenSSL 3/4) locally; splitting `openssl` availability, X.509 syntax, expiry, and private-key parsing must avoid Bash 4.3+ constructs and OpenSSL 3-only flags while preserving exact exit codes and safe env parsing.
3. `scripts/prod-smoke.mjs:32-40, 77-104, 263-292`: drives both `pnpm prod:smoke` and `pnpm release:smoke`; adding an ephemeral Caddy guard container and an `unhealthy` multi-service release rehearsal must bind ephemeral/isolated ports, clean up containers/temp dirs in `finally`, avoid mutating `GP_DEPLOY_OVERRIDE` across rollback, and assert exact exit codes and messages without flakiness.

## 3. Follow-up Triage Table (Verified Against `main` `2ebdeeb`)

| # | Source PR | Original Ref | File:Line on `main` (`2ebdeeb`) | Still Valid? | Classification & Planned Fix / Drop Reason |
|---|---|---|---|---|---|
| 1 | PR #7 (#1) | `scripts/prod-smoke.mjs:85-87` | `scripts/prod-smoke.mjs:86-103` (shifted by PR #9; `run()` at `:32-40`) | **Yes** | **Keep (Tighten test):** Capture `{ status, signal, error, stdout, stderr }` via a `runWithOutput` helper and tighten `expectRejected` to assert `error === undefined`, `signal === null`, exact exit code `1`, and the exact diagnostic stderr message for every negative `bootstrap-vps.sh --validate-only` case. |
| 2 | PR #7 (#2) | `infra/deploy.sh:43-49` | `infra/deploy.sh:43-49` | **Yes** | **Keep (Fix + negative test):** Replace the `awk` one-liner at `:45` with a self-contained Compose-compatible `read_env_value` Bash helper (handling leading whitespace, `export`, spaces around `=`, single/double quotes with optional `#` comments, unquoted ` #` comments, CRLF, never `source`/`eval`) plus an explicit empty-`GP_TLS_DIR` guard before the loop. Add `verifyDeployPreflight` in `scripts/prod-smoke.mjs` (runs in both `prod:smoke` and `release:smoke`) testing missing files for all 4 TLS filenames (`Missing TLS file: <file>`, exit `1`), unset `GP_TLS_DIR`, lock cleanup, and Compose `export`/inline-comment forms passing pre-flight. |
| 3 | PR #7 (#3) | `infra/Caddyfile:46-52`, `:10-18` | `infra/Caddyfile:10-18`, `:46-52` | **Yes** | **Keep (Add tests; no Caddyfile change):** Assert SNI-less fallback (`portal.pem` fingerprint, cross-CA `DEPTH_ZERO_SELF_SIGNED_CERT`, HTTP `404` on `/` and `/api/health`) and unknown-host `404` (`unknown.local.test`) in `e2e/tests/production.spec.ts`. Assert allowlist `403` (including spoofed `CF-Connecting-IP` rejection across portal, game, unknown-host, and SNI-less requests) and loopback `/__caddy_health` `200` precedence via an ephemeral `caddy:2.10-alpine` container (`CADDY_ALLOWED_IPS=203.0.113.0/24`) in `scripts/prod-smoke.mjs`. |
| 4 | PR #7 (#4) | `infra/bootstrap-vps.sh:38-46` | `infra/bootstrap-vps.sh:30-48` | **Yes** | **Keep (Fix + test):** Upgrade `read_env_value` to match Docker Compose `.env` syntax (leading whitespace, optional `export`, spaces around `=`, quoted values with trailing `#` comments, unquoted ` #` comments, CRLF, no `source`/`eval`, Bash 3.2/4.2-safe regex variables). Add positive and negative Compose-form env-file tests in `scripts/prod-smoke.mjs`. |
| 5 | PR #7 (#5) | `infra/bootstrap-vps.sh:77-79`, `:82-83` | `infra/bootstrap-vps.sh:75-87` (and pre-flight before `:114`) | **Yes** | **Keep (Fix + negative tests):** Check `command -v openssl` right after file-existence checks (before any external commands) so missing `openssl` exits `1` with `openssl is required to validate TLS certificates`. In `validate_cert_pair`, separate X.509 parse (`$label certificate is invalid`), expiry (`$label certificate is expired`), cert pubkey extraction, and private key parse (`$label private key is invalid`) from key mismatch (`$label certificate and key do not match`), without swallowing `openssl` failures via `\|\| true`. Assert every branch with exact exit code + stderr in `scripts/prod-smoke.mjs`. |
| 6 | PR #7 (#6) | `e2e/tests/production.spec.ts:59-60` (`:52`, `:56`) | `e2e/tests/production.spec.ts:52, 56, 59-60` (and `:156`) | **Yes** | **Keep (Tighten test):** Derive `gameDomain` and `DNS:*.${gameDomain}` from `GP_SMOKE_GAME_HOST` instead of hard-coding `DNS:*.games.local.test` (also updating `:156` preview host check for consistency), and assert exact `{ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }` on both cross-CA rejections at `:59-60`. |
| 7 | PR #7 (#7) | `README.md:86`, `infra/deploy.sh:47-49` | `README.md:86`, `infra/deploy.sh:47-49` | **No (Dropped)** | **Drop (Moot):** Production is already live on the sole CentOS 7 VPS, where `infra/bootstrap-vps.sh` has already run with the 4-file per-host TLS layout (`portal.pem`, `portal-key.pem`, `game.pem`, `game-key.pem`). No legacy `origin.pem` host exists, `origin.pem` no longer appears in the repo, `infra/deploy.sh:47-49` already fails fast before touching containers with `Missing TLS file: portal.pem`, and `README.md:86` already documents the 4-file bootstrap flow. Adding a legacy upgrade note now would be dead operator clutter. |
| 8 | PR #8 (#1) | `infra/deploy.sh:80` | `infra/deploy.sh:80` (loop `:75-82`) | **Yes** | **Keep (Fix):** Add `</dev/null` to `compose "$sha" logs --no-color --tail 40 "$svc" </dev/null >&2 \|\| true` at `infra/deploy.sh:80` so child commands inside `while IFS='\|' read -r ...; do ... done <<< "$ps_out"` cannot consume remaining lines of `$ps_out`. |
| 9 | PR #8 (#2) | `scripts/prod-smoke.mjs` | `scripts/prod-smoke.mjs:282-287` (shifted by PR #9) | **Yes** | **Keep (Add assertions):** In `scripts/prod-smoke.mjs` (`--release`), capture stderr on the `failed` (503) deploy and assert exit `1`, `Release <failed> failed.`, `ps -a` service lines, bounded log output, and zero leaked secrets. Add a fast `unhealthy` release SHA whose per-release `docker-compose.prod.yml` makes two services (`worker` and `game-edge`) exit `1` with unique markers (`diag-marker-worker`, `diag-marker-game-edge`) and `restart: "no"`, asserting exit `1`, rollback to `initial`, and stderr containing both `=== Logs for worker (` and `=== Logs for game-edge (` headers plus both markers (proving both `matched=1` diagnostics and Item #8's multi-service `</dev/null` loop fix). |

## 4. Design

### 4.1 Compose-Compatible Safe `.env` Parsing (`infra/bootstrap-vps.sh` & `infra/deploy.sh`)
- Keep `read_env_value` inline in both `infra/bootstrap-vps.sh` and `infra/deploy.sh` (do **not** introduce a shared `infra/*.sh` helper because `.github/workflows/release.yml:117` only archives `deploy.sh`, `docker-compose.prod.yml`, and `Caddyfile`).
- Empirical `docker compose config` behavior to match without `source`/`eval`, using Bash 3.2 (macOS) and Bash 4.2 (CentOS 7) compatible constructs (store regexes in variables to avoid Bash 3.2 `[[ =~ ]]` quoting differences):
  1. Strip trailing `\r` (`line=${line%$'\r'}`).
  2. Trim leading horizontal whitespace (`[[:space:]]`), strip optional `export[[:space:]]+` prefix, and trim leading whitespace again.
  3. Match `^${key}[[:space:]]*=(.*)$` (only called with fixed identifier keys `PORTAL_HOST`, `GAME_DOMAIN`, `GP_TLS_DIR`); last matching assignment wins.
  4. Trim leading horizontal whitespace on the raw RHS for quote detection:
     - Single-quoted (`^'([^']*)'([[:space:]]*(#.*)?)?$`): capture inner text verbatim.
     - Double-quoted (`^"([^"]*)"([[:space:]]*(#.*)?)?$`): capture inner text.
     - Unquoted: strip inline comment starting with space+hash (`value=${raw_rhs%% #*}`, preserving literal `#` when not preceded by space, matching `docker compose config`), then trim leading and trailing whitespace.
- In `infra/deploy.sh:43-49`:
  - If `tls_dir` is empty after checking `${GP_TLS_DIR:-}`, resolve via `tls_dir=$(read_env_value "$GP_ENV_FILE" GP_TLS_DIR)`.
  - Guard `[ -n "$tls_dir" ] || { echo "Missing GP_TLS_DIR in deployment environment" >&2; exit 1; }` before iterating `for tls_file in portal.pem portal-key.pem game.pem game-key.pem; do [ -r "$tls_dir/$tls_file" ] || { echo "Missing TLS file: $tls_file" >&2; exit 1; }; done`.

### 4.2 OpenSSL Pre-flight & Distinct Certificate/Key Diagnostics (`infra/bootstrap-vps.sh`)
- Immediately after the required-file existence loop (`infra/bootstrap-vps.sh:26-28`, before calling any external binary such as `tr`), verify:
  ```bash
  command -v openssl >/dev/null 2>&1 || { echo 'openssl is required to validate TLS certificates' >&2; exit 1; }
  ```
  Because lines `1-28` under `--validate-only` use only Bash builtins, testing with `PATH=/nonexistent` (via `/bin/bash`) deterministically exercises this guard on both macOS and Linux.
- In `validate_cert_pair` (`infra/bootstrap-vps.sh:75-87`), replace the combined check and `|| true` key extractions with distinct OpenSSL 1.0.2k–4.x compatible stages (all with `</dev/null`):
  1. `openssl x509 -in "$cert" -noout </dev/null >/dev/null 2>&1` → else `echo "$label certificate is invalid" >&2; exit 1`.
  2. `openssl x509 -in "$cert" -noout -checkend 0 </dev/null >/dev/null 2>&1` → else `echo "$label certificate is expired" >&2; exit 1`.
  3. `cert_public=$(openssl x509 -in "$cert" -noout -pubkey </dev/null 2>/dev/null)` (no `|| true`) → if non-zero or empty: `echo "Failed to extract public key from $label certificate" >&2; exit 1`.
  4. `key_public=$(openssl pkey -in "$key" -pubout </dev/null 2>/dev/null)` (no `|| true`) → if non-zero or empty: `echo "$label private key is invalid" >&2; exit 1`.
  5. `[ "$cert_public" = "$key_public" ]` → else `echo "$label certificate and key do not match" >&2; exit 1`.
- Existing SAN validation (`:88-106`) stays unchanged.

### 4.3 `while read` Stdin Isolation (`infra/deploy.sh:80`)
- In `dump_unhealthy_logs` (`infra/deploy.sh:75-82`), update line `:80` to:
  ```bash
  compose "$sha" logs --no-color --tail 40 "$svc" </dev/null >&2 || true
  ```
  so `docker compose logs` never inherits the here-string stdin (`<<< "$ps_out"`) and cannot truncate subsequent loop iterations.

### 4.4 Tightened Negative Tests & Caddy Guard Verification (`scripts/prod-smoke.mjs`)
- Add `runWithOutput(executable, args, { env = process.env } = {})` using `spawnSync(executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })` returning `{ status, signal, error, stdout, stderr }`, plus a shared `assertRejected(label, result, { status = 1, stderr })` helper requiring `!result.error`, `result.signal === null`, `result.status === status`, and `result.stderr.includes(stderr)` (printing actual status/stdout/stderr on failure).
- **Tighten `verifyBootstrapValidation` (`scripts/prod-smoke.mjs:77-104`)**:
  - Assert positive case stdout contains `Validated bootstrap inputs for ${portalHost} and *.${gameDomain}.`.
  - Assert Compose-compatible `.env` forms (`export PORTAL_HOST='play.local.test' # prod portal`, `  GAME_DOMAIN = "games.local.test" # wildcard`, plus unquoted ` # comment` variant) pass with exit `0` and the same stdout.
  - Assert negative cases with exact exit code `1` and exact stderr substrings:
    1. Swapped portal/game certs → `Portal certificate SANs do not cover ${portalHost}`
    2. Mismatched portal key → `Portal certificate and key do not match`
    3. Mismatched game key → `Game certificate and key do not match`
    4. Non-wildcard game cert → `Game certificate SANs do not cover *.${gameDomain}`
    5. Expired portal cert → `Portal certificate is expired`
    6. Corrupt/non-PEM portal cert → `Portal certificate is invalid`
    7. Corrupt/non-PEM portal key → `Portal private key is invalid`
    8. Missing `openssl` binary (`/bin/bash infra/bootstrap-vps.sh --validate-only ...` with `env: { PATH: '/nonexistent' }`) → `openssl is required to validate TLS certificates`
    9. Empty-via-comment `PORTAL_HOST= # comment` → `PORTAL_HOST is missing or invalid in env file`
- **Add `verifyDeployPreflight` (`scripts/prod-smoke.mjs`, invoked before Docker build for both `prod:smoke` and `release:smoke`)**:
  - Uses an isolated temp deploy root under `directory`, `GP_DEPLOY_MODE=local`, `GP_DEPLOY_PROJECT=gp-smoke-00000000`, `GP_DEPLOY_ORIGIN=https://play.local.test:${port}`, dummy override file, and a 40-hex SHA (`0`.repeat(40)).
  - For each of `portal.pem`, `portal-key.pem`, `game.pem`, `game-key.pem`: copy the other 3 files into a temp cert dir, run `infra/deploy.sh`, assert exit `1`, exact stderr `Missing TLS file: <file>`, and confirm `.deploy-lock` does not remain.
  - With `GP_TLS_DIR` omitted from `.env.production` (and unset in process env): assert exit `1`, exact stderr `Missing GP_TLS_DIR in deployment environment`, and `.deploy-lock` removed.
  - With `.env.production` using Compose forms (`export GP_TLS_DIR='${tlsDir}' # certs`, double-quoted with `# comment`, and unquoted with ` # comment`) and all 4 TLS files present (no release bundle created): assert exit `1` and exact stderr `Release bundle is incomplete` (proving `deploy.sh` parsed `GP_TLS_DIR` and passed TLS pre-flight without touching Docker).
- **Add `verifyCaddyGuard` (`scripts/prod-smoke.mjs`, invoked in both `prod:smoke` and `release:smoke`)**:
  - Launches an ephemeral `caddy:2.10-alpine` container (`docker run -d --name ${project}-guard -p 127.0.0.1::2443 -v ${resolve('infra/Caddyfile')}:/etc/caddy/Caddyfile:ro -v ${tlsDir}:/run/gp-tls:ro -e PORTAL_HOST=${portalHost} -e GAME_DOMAIN=${gameDomain} -e CADDY_ALLOWED_IPS=203.0.113.0/24 -e CADDY_TRUSTED_PROXIES=203.0.113.0/24 caddy:2.10-alpine`), always removed in `finally` (`docker rm -f`).
  - Queries mapped host port via `docker port <cid> 2443/tcp` and polls until Caddy accepts connections (up to 15s).
  - Asserts via `node:https` (pinned to `portalCert`/`gameCert`, `rejectUnauthorized: true`, with `checkServerIdentity: () => undefined` only for unknown/SNI-less host checks while still verifying exact `fingerprint256`):
    1. `portalHost` (`/` and `/api/health`, with and without spoofed `CF-Connecting-IP: 203.0.113.5`) → HTTP `403`.
    2. `gameHost` (`/` with spoofed `CF-Connecting-IP: 203.0.113.5`) → HTTP `403`.
    3. `unknown.local.test` (`/`) and SNI-less (`127.0.0.1`, `/`) → HTTP `403`.
    4. Inside the container (`docker exec <cid> wget --no-check-certificate -q -S -O /dev/null https://127.0.0.1:2443/__caddy_health`) → exit `0` and HTTP `200` (proving `@health` precedes `@blocked` even when loopback is outside `CADDY_ALLOWED_IPS`).
- **Assert `deploy.sh` failure diagnostics in `releaseRun` (`scripts/prod-smoke.mjs:263-292`)**:
  - Capture stdout/stderr on `bash infra/deploy.sh ${failed}` (503 healthcheck failure, `matched=0` branch): assert `status === 1`, `releaseState() === initial`, stderr contains `Release ${failed} failed.`, contains `ps -a` status lines referencing `caddy` and `api`, contains bounded container log output, and contains **none** of `[postgresPassword, values.BETTER_AUTH_SECRET, values.GAME_PREVIEW_SECRET, values.S3_SECRET_ACCESS_KEY]`.
  - Stage a fourth release SHA `unhealthy = '4'.repeat(40)` with `releases/${unhealthy}/docker-compose.prod.yml` modifying `worker` and `game-edge` only (asserting replacements matched) to add `restart: "no"` and `command: ["sh", "-c", "echo diag-marker-worker >&2; exit 1"]` / `command: ["sh", "-c", "echo diag-marker-game-edge >&2; exit 1"]` (leaving `releases/${initial}/docker-compose.prod.yml` and `GP_DEPLOY_OVERRIDE` untouched so rollback succeeds).
  - Run `bash infra/deploy.sh ${unhealthy}` with `runWithOutput`, asserting `status === 1`, `releaseState() === initial`, stderr contains `Release ${unhealthy} failed.`, both `=== Logs for worker (state=` and `=== Logs for game-edge (state=`, both `diag-marker-worker` and `diag-marker-game-edge` (verifying `matched=1` diagnostics and multi-service `while read` continuation after `</dev/null`), and zero leaked secret values.

### 4.5 Per-Host SNI, SNI-less Fallback & Unknown-Host 404 Assertions (`e2e/tests/production.spec.ts`)
- Derive `gameDomain` from `gameHost`:
  ```ts
  const dotIndex = gameHost.indexOf('.');
  expect(dotIndex).toBeGreaterThan(0);
  const gameDomain = gameHost.slice(dotIndex + 1);
  const gameWildcardSan = `DNS:*.${gameDomain}`;
  ```
  Replace hard-coded `'DNS:*.games.local.test'` at `:52` and `:56` with `gameWildcardSan` (and `:156` with `` `g-qa-${buildId}.${gameDomain}` ``).
- Tighten cross-CA rejection assertions at `:59-60`:
  ```ts
  await expect(inspectServerCert(port, portalHost, gamePem)).rejects.toMatchObject({
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });
  await expect(inspectServerCert(port, gameHost, portalPem)).rejects.toMatchObject({
    code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  });
  ```
- Extend the TLS/Caddy test (or add a sibling test in `e2e/tests/production.spec.ts`) against the running smoke Caddy:
  - **SNI-less fallback**: connect to `127.0.0.1:${port}` without `servername`, verify peer cert `fingerprint256 === expectedPortal.fingerprint256` (with `ca: portalPem, rejectUnauthorized: true, checkServerIdentity: () => undefined`), assert cross-CA against `gamePem` rejects with `{ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }`, and assert `GET /` and `GET /api/health` with `Host: 127.0.0.1` return HTTP `404` with empty body.
  - **Unknown-host 404**: connect with `servername: 'unknown.local.test'` and `Host: unknown.local.test`, verify peer cert `fingerprint256 === expectedPortal.fingerprint256`, and assert `GET /` and `GET /api/health` return HTTP `404` with empty body.

## 5. Files Touched

- **Create**:
  - `docs/specs/2026-12-05-infra-review-followups/SPEC.md` (this spec)
- **Modify (during Slice S1)**:
  - `infra/bootstrap-vps.sh`
  - `infra/deploy.sh`
  - `scripts/prod-smoke.mjs`
  - `e2e/tests/production.spec.ts`
- **Modify (at `neon-ship` only, if applicable)**:
  - `CHANGELOG.md` (≤3-line entry)
- **Deliberately Untouched (`MUST NOT TOUCH`)**:
  - `apps/**`, `packages/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `.github/workflows/release.yml`, `e2e/tests/auth.spec.ts` (open PR #10)
  - `infra/Caddyfile`, `infra/docker-compose.prod.yml`, `infra/docker-compose.dev.yml`, `README.md`, `DECISIONS.md` (no architectural or production-config changes required)

## 6. Risks Ranked (High → Low)

1. **Bash 3.2 (macOS) vs Bash 4.2 (CentOS 7) regex/parameter-expansion divergence in `read_env_value`**. *Mitigation*: store regex patterns in shell variables (never inline escaped quotes in `[[ =~ ]]`), avoid Bash 4.3+ features (`local -n`, `${var,,}`), verify with `bash -n`, and exercise all Compose `.env` forms in `verifyBootstrapValidation` and `verifyDeployPreflight`.
2. **Release smoke `unhealthy` diagnostics test interfering with rollback or hanging on `--wait-timeout 180`**. *Mitigation*: override `worker` and `game-edge` only inside `releases/${unhealthy}/docker-compose.prod.yml` (never in `GP_DEPLOY_OVERRIDE`) with `restart: "no"` and immediate `exit 1` so Compose fails in ~1–2s and `restore "${initial}"` uses the untouched `initial` manifest; assert replacement matched before running.
3. **Ephemeral Caddy guard container leaking on failure or colliding on ports**. *Mitigation*: bind `127.0.0.1::2443` (OS-assigned ephemeral port queried via `docker port`), use unique `${project}-guard` container name, poll readiness with a bounded timeout, and always clean up via `docker rm -f` in `finally`.
4. **Accidental secret exposure in captured stderr logs**. *Mitigation*: assert in `release:smoke` that captured `deploy.sh` stderr never contains generated secret values, and avoid printing raw env contents in any failure message.
5. **Forgetting `.github/workflows/release.yml` tar allowlist**. *Mitigation*: keep `read_env_value` self-contained inside `infra/deploy.sh` with zero new files under `infra/`.

## 7. Test Plan & Focused Toolsets

- **Shell syntax check**:
  - `bash -n infra/bootstrap-vps.sh infra/deploy.sh`
- **Script lint & workspace check (`<TEST_CMD>`)**:
  - `pnpm exec eslint scripts/prod-smoke.mjs && pnpm check`
- **Local production rehearsal**:
  - `pnpm prod:smoke` — exercises tightened `verifyBootstrapValidation` (positive + Compose env forms + 9 exact-exit/exact-stderr negative cases including missing `openssl`, invalid cert, expired cert, invalid key), `verifyDeployPreflight` (all 4 missing TLS files, missing `GP_TLS_DIR`, Compose env forms), `verifyCaddyGuard` (403 across portal/game/unknown/SNI-less + spoofed `CF-Connecting-IP` + loopback `/__caddy_health` 200), `verifyProdComposeSecurityOpt`, `verifyNoProdFixtureSeeding`, full Docker stack, and Playwright `e2e/tests/production.spec.ts` (derived wildcard SAN, `DEPTH_ZERO_SELF_SIGNED_CERT` cross-CA assertions, SNI-less fallback & unknown-host 404).
- **Local release & diagnostics rehearsal**:
  - `pnpm release:smoke` — runs all `prod:smoke` pre-boot checks plus `infra/deploy.sh` initial deploy, `failed` (503) deploy with `matched=0` diagnostic stderr & secret-leak assertions + automatic rollback, `unhealthy` (`worker` + `game-edge`) deploy with `matched=1` multi-service diagnostic stderr (`=== Logs for worker`, `=== Logs for game-edge`, both markers) & automatic rollback, replacement deploy, explicit rollback, and `production.spec.ts`.
- **Focused toolsets**: local CLI, Docker, OpenSSL, and headless Playwright via `pnpm prod:smoke` / `pnpm release:smoke` only. No live browser MCP, no SSH, no VPS/GitHub/Cloudflare access.

## 8. What We Will NOT Do

- No changes to `apps/**`, `packages/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `.github/workflows/release.yml`, or `e2e/tests/auth.spec.ts`.
- No changes to `infra/Caddyfile`, `infra/docker-compose.prod.yml`, `infra/docker-compose.dev.yml`, `README.md` (Item #7 dropped as moot), or `DECISIONS.md` (no new architectural decision).
- No extracting a shared `infra/*.sh` helper file that `.github/workflows/release.yml` would fail to bundle.
- No loosening of any existing test, timeout, TLS check, or coverage threshold.
- No SSH to the VPS, no production access, no GitHub secrets/variables changes, and no Cloudflare DNS/rule changes.

## 9. Execution Mode & Slices

**Execution Mode**: Single sequential slice (**S1**) via `neon-slice` on worktree/branch `infra-review-followups`. All 8 valid follow-ups share `scripts/prod-smoke.mjs` as their verification harness and couple exact shell error strings (`infra/bootstrap-vps.sh`, `infra/deploy.sh`) to assertions in `scripts/prod-smoke.mjs` / `e2e/tests/production.spec.ts`, so parallel slicing would create file-ownership conflicts and duplicate ~3-minute Docker smoke runs.

| Slice | Owns | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|
| **S1** | `infra/bootstrap-vps.sh`, `infra/deploy.sh`, `scripts/prod-smoke.mjs`, `e2e/tests/production.spec.ts` | `apps/**`, `packages/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `.github/workflows/release.yml`, `e2e/tests/auth.spec.ts`, `infra/Caddyfile`, `infra/docker-compose.prod.yml`, `infra/docker-compose.dev.yml`, `README.md`, `DECISIONS.md` | All 8 valid items (#1–#6, #8–#9) are implemented per Section 4; `bash -n infra/bootstrap-vps.sh infra/deploy.sh`, `pnpm exec eslint scripts/prod-smoke.mjs`, `pnpm check`, `pnpm prod:smoke`, and `pnpm release:smoke` all pass locally with pasted real output; no stray files exist in `git status --untracked-files=all`. |

### Command Runbook

- **Slice S1**:
  `Use neon-slice to execute Slice S1 from docs/specs/2026-12-05-infra-review-followups/SPEC.md (verify with bash -n infra/bootstrap-vps.sh infra/deploy.sh && pnpm exec eslint scripts/prod-smoke.mjs && pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Review (fresh thread, `Gemini 4 Neon · HIGH`, or allowlisted fallback)**:
  `Use neon-review to audit the combined diff against docs/specs/2026-12-05-infra-review-followups/SPEC.md and DECISIONS.md (verify with bash -n infra/bootstrap-vps.sh infra/deploy.sh && pnpm exec eslint scripts/prod-smoke.mjs && pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Fix (if Severity 1–2 > 0, then re-run `neon-review` in a fresh thread)**:
  `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-05-infra-review-followups/SPEC.md (test-first, verify with bash -n infra/bootstrap-vps.sh infra/deploy.sh && pnpm exec eslint scripts/prod-smoke.mjs && pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Escalate (if 2 consecutive identical failures / oscillation, or after 3 review/fix rounds)**:
  - 2 strikes on one hard bug → stop patching, re-check `docs/specs/2026-12-05-infra-review-followups/SPEC.md`, and run `/boost Fix <bug summary> at <file:line>; repro: <repro>; verify with bash -n infra/bootstrap-vps.sh infra/deploy.sh && pnpm check && pnpm prod:smoke && pnpm release:smoke`.
  - After 3 review/fix rounds with Severity 1–2 still > 0 → stop looping, run `neon-handoff`, and revisit `docs/specs/2026-12-05-infra-review-followups/SPEC.md` with `neon-plan`.
- **Ship (when Severity 1–2 = 0)**:
  `Use neon-ship to filter temporary files, update CHANGELOG.md, and open a Draft PR.`
- **Merge & Cleanup (owner-gated, after PR ready)**:
  `Use neon-merge to merge into main, sync local, and clean up the worktree.`
