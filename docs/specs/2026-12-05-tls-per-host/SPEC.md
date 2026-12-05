# SPEC: Per-host Origin TLS certificates for the production stack (v1.1 T7 follow-up)

> Status: **Approved (design locked by owner; D35)**. Builds on `docs/specs/2026-12-04-v1.1-prod-alignment/SPEC.md` (T6/T7) and `DECISIONS.md` (D19–D30, D35).

## 1. Goal
Configure the production Caddy entrypoint, VPS bootstrap/deploy scripts, local production/release smoke rehearsals, and deployment docs to manage and serve **two separate Cloudflare Origin TLS certificate pairs** — one for the portal host (`{$PORTAL_HOST}`) and one wildcard certificate for game hosts (`*.{$GAME_DOMAIN}`) — so Cloudflare Full (strict) succeeds on both domains without HTTP 526 errors.

## 2. Codebase Map & Top 3 Riskiest Files
```
infra/Caddyfile              Single-port (:2443) TLS proxy; routes portal (/api + web) and *.GAME_DOMAIN (game-edge)
infra/bootstrap-vps.sh       Root one-time VPS bootstrap: validates & installs env, certs (/opt/gp/certs/), deploy SSH key
infra/deploy.sh              SHA-based release deploy + healthcheck + rollback; sets GP_TLS_DIR=/opt/gp/certs in prod
infra/docker-compose.prod.yml Production stack; mounts ${GP_TLS_DIR}:/run/gp-tls:ro into caddy:2.10-alpine
scripts/prod-smoke.mjs       Local Docker rehearsal for pnpm prod:smoke and pnpm release:smoke (--release) + --perf
e2e/tests/production.spec.ts Production Playwright smoke (portal, game iframe, Mailpit signup, >10MB upload, TLS SNI)
e2e/tests/perf.spec.ts       Lighthouse CI & SDK gzip check over local Caddy (connects via 127.0.0.1 with Host header)
README.md                    "Production packaging" and "Releases" operator documentation
DECISIONS.md                 Append-only architectural decision log (D1–D35)
```

Top 3 riskiest files (base `HEAD` lines before S1):
1. `infra/Caddyfile:10-41`: single `https://:2443` site block loads one pair (`origin.pem`/`origin-key.pem` at `:12`), causing Cloudflare Full (strict) 526 on whichever host is not in that certificate's SANs; splitting into per-host site blocks must preserve SNI-less `https://127.0.0.1:2443/__caddy_health`, allowlist 403, Cloudflare `trusted_proxies`/`CF-Connecting-IP`, `/api` + `/.well-known/jwks.json` routing to `api:4000`, and 404 fallback.
2. `infra/bootstrap-vps.sh:5-54`: accepts only one cert/key and does not validate SAN coverage; VPS runs CentOS 7 (OpenSSL 1.0.2k, Bash 4.2) while local checks run on macOS/Ubuntu (OpenSSL 3/4, Bash 3.2/5), so env parsing and SAN extraction must be portable and never `source`/`eval` the env file.
3. `scripts/prod-smoke.mjs:41-90`: generates one combined SAN cert (`DNS:play.local.test,DNS:*.games.local.test`) and injects a failing health route into `Caddyfile` for `--release`; must generate two separate single-scope certs, keep `GP_TLS_DIR` clean, trust both in `worker`'s `NODE_EXTRA_CA_CERTS`, and fail if Caddy serves the wrong cert for either SNI host.

## 3. Design
- **Fixed certificate filenames** under `GP_TLS_DIR` (`/opt/gp/certs/` on VPS, mounted read-only at `/run/gp-tls` in Caddy):
  - Portal: `portal.pem`, `portal-key.pem`
  - Game wildcard: `game.pem`, `game-key.pem`
- **`infra/Caddyfile`**:
  - Shared snippet `(gp_guard)` enforces `@health` (`127.0.0.1`/`::1` + `/__caddy_health` → `200`) and `@blocked` (`not remote_ip {$CADDY_ALLOWED_IPS}` → `403`).
  - `https://{$PORTAL_HOST}:2443` loads `/run/gp-tls/portal.pem` + `/run/gp-tls/portal-key.pem`, enables `encode gzip`, imports `gp_guard`, forwards `/api`, `/api/*`, `/.well-known/jwks.json` to `api:4000` (setting `X-Forwarded-For {client_ip}`), and everything else to `web:3000`.
  - `https://*.{$GAME_DOMAIN}:2443` loads `/run/gp-tls/game.pem` + `/run/gp-tls/game-key.pem`, enables `encode gzip`, imports `gp_guard`, and forwards to `game-edge:8787`.
  - Catch-all `https://:2443` loads `/run/gp-tls/portal.pem` + `/run/gp-tls/portal-key.pem`, imports `gp_guard`, and returns `404` so SNI-less loopback health checks (`https://127.0.0.1:2443/__caddy_health`) and unknown hosts complete TLS and hit the same guard/404 behavior.
  - Global block stays identical (`admin off`, `auto_https disable_redirects`, `trusted_proxies static {$CADDY_TRUSTED_PROXIES}`, `client_ip_headers CF-Connecting-IP`, single port `2443` per D28).
- **`infra/bootstrap-vps.sh`**:
  - Signature: `sudo bootstrap-vps.sh [--validate-only] <env-file> <portal-cert> <portal-key> <game-cert> <game-key> <deploy-public-key> [docker-rpm-directory]`.
  - Reads `PORTAL_HOST` and `GAME_DOMAIN` from `<env-file>` safely without `source`/`eval`, validates both are well-formed hostnames, and checks for both pairs: unexpired (`openssl x509 -checkend 0`), public key matches private key (`openssl x509 -pubkey` vs `openssl pkey -pubout` with `</dev/null`), and `X509v3 Subject Alternative Name` (parsed portably via `openssl x509 -noout -text` after `X509v3 extensions:` for OpenSSL 1.0.2k–4.x compatibility) covers `PORTAL_HOST` (exact or single-label wildcard) for portal and exact `*.<GAME_DOMAIN>` for game.
  - `--validate-only` runs all input/cert/SAN/SSH-key validations without requiring root or modifying `/opt/gp`.
  - Installs `.env.production` and all four TLS files into `/opt/gp/certs/` using the existing `copy_once` semantics (mode `600`, owner `deploy`, abort if an existing file differs).
- **`infra/deploy.sh` & `infra/docker-compose.prod.yml`**:
  - `infra/docker-compose.prod.yml` already mounts `${GP_TLS_DIR:?Set GP_TLS_DIR}:/run/gp-tls:ro` with no hard-coded cert filename; keep unchanged.
  - `infra/deploy.sh` verifies all four files (`portal.pem`, `portal-key.pem`, `game.pem`, `game-key.pem`) are readable inside `GP_TLS_DIR` (or `GP_TLS_DIR` from `GP_ENV_FILE` in local mode) before starting containers, failing fast instead of waiting on a Caddy health timeout.
- **Local smoke rehearsals (`scripts/prod-smoke.mjs` & `e2e/tests/production.spec.ts`)**:
  - Generate two separate EC P-256 self-signed pairs in `<tmp>/certs/` (`portal.pem` with SAN `DNS:play.local.test` only; `game.pem` with SAN `DNS:*.games.local.test` only), mount `<tmp>/certs` as `GP_TLS_DIR`, and mount a separate combined CA bundle into `worker` (`NODE_EXTRA_CA_CERTS`) so synthetic checks trust both certs.
  - Exercise `infra/bootstrap-vps.sh --validate-only` against both the valid pairs and negative cases (swapped certs, mismatched portal key, mismatched game key, non-wildcard game cert, expired portal cert).
  - In `e2e/tests/production.spec.ts` (executed by both `pnpm prod:smoke` and `pnpm release:smoke`), connect via `node:tls` with strict `rejectUnauthorized: true` for both `play.local.test` and `g-sample.games.local.test`, asserting exact SHA-256 certificate fingerprints, expected SANs, mutual exclusion, and rejection when verified against the other host's certificate.
- **Docs & Decisions**:
  - Update `README.md` ("Production packaging" and "Releases") with the 4 TLS filenames and updated `bootstrap-vps.sh` usage.
  - Append D35 to `DECISIONS.md` (append-only, refines D21/D26).

## 4. Files Touched
- **Create**:
  - `docs/specs/2026-12-05-tls-per-host/SPEC.md`
- **Modify**:
  - `infra/Caddyfile`
  - `infra/bootstrap-vps.sh`
  - `infra/deploy.sh`
  - `scripts/prod-smoke.mjs`
  - `e2e/tests/production.spec.ts`
  - `README.md`
  - `DECISIONS.md` (append-only)
  - `CHANGELOG.md` (3-line entry at `neon-ship`)
- **Deliberately untouched**:
  - `infra/docker-compose.prod.yml` (already mounts `${GP_TLS_DIR}:/run/gp-tls:ro` with no filename references)
  - `apps/**`, `packages/**`, `.github/workflows/release.yml`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `infra/certs/**`, `.env*`

## 5. Risks Ranked (high → low)
1. **SNI-less loopback requests break when splitting `infra/Caddyfile`** (`https://127.0.0.1:2443/__caddy_health` and `perf.spec.ts` `/sdk/v1.js`). *Mitigation*: retain a fallback `https://:2443` site block using `portal.pem` and the shared `(gp_guard)` snippet; verified live in `pnpm prod:smoke` and `pnpm release:smoke`.
2. **OpenSSL / Bash version skew between CentOS 7 VPS (OpenSSL 1.0.2k, Bash 4.2) and local/CI hosts (macOS Bash 3.2, OpenSSL 3/4)**. *Mitigation*: avoid `-ext` and Bash 4+ parameter case expansion; parse `openssl x509 -noout -text` under `X509v3 extensions:` with `awk`, lowercase via `tr`, pass `</dev/null` to OpenSSL commands, and test `bash -n` + `--validate-only` positive/negative cases.
3. **Silent false-positive TLS smoke (e.g. `ignoreHTTPSErrors: true` hiding a wrong certificate)**. *Mitigation*: dedicated `node:tls` SNI test with `rejectUnauthorized: true`, per-host CA pinning, SHA-256 fingerprint equality, and negative cross-CA rejection checks in `e2e/tests/production.spec.ts`.
4. **Release rollback rehearsal broken by Caddyfile refactor**. *Mitigation*: fail explicitly in `scripts/prod-smoke.mjs` if the `/api/health 503` injection string is not matched, and verify full `pnpm release:smoke`.

## 6. Test Plan & Focused Toolsets
- `<TEST_CMD>`: `pnpm check` (lint + typecheck + unit/integration tests across all workspaces).
- Local production & release rehearsals:
  - `pnpm prod:smoke`: runs `bootstrap-vps.sh --validate-only` (1 positive + 5 negative cases), boots full Docker production stack with 2 distinct self-signed certs, runs Playwright `production.spec.ts` (per-host SNI certificate selection + portal/game/Mailpit/upload flow).
  - `pnpm release:smoke`: runs `bootstrap-vps.sh --validate-only`, deploys via `infra/deploy.sh` (verifying 4-file TLS pre-flight, initial deploy, automatic rollback on failed healthcheck, replacement deploy, explicit rollback), then runs `production.spec.ts` including the per-host SNI certificate test.
- Syntax check: `bash -n infra/bootstrap-vps.sh infra/deploy.sh`.
- No live browser MCPs or VPS/Cloudflare access required; Playwright runs headless against loopback Docker Compose only.

## 7. What We Will NOT Do
- No changes to business logic under `apps/*` or `packages/*`.
- No changes to `.github/workflows/release.yml` secrets/gating, DB migrations, or `pnpm-lock.yaml`.
- No reading, copying, committing, or printing of `.env*` values or `infra/certs/**` contents.
- No SSH to the VPS, no GitHub secret/variable/environment changes, no Cloudflare DNS/rule changes, and no merging to `main`.

## 8. Execution Mode & Slices
Single sequential slice executed via `neon-slice` on the isolated worktree/branch `tls-per-host`:

| Slice | Owns | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|
| **S1** | `docs/specs/2026-12-05-tls-per-host/SPEC.md`, `infra/Caddyfile`, `infra/bootstrap-vps.sh`, `infra/deploy.sh`, `scripts/prod-smoke.mjs`, `e2e/tests/production.spec.ts`, `README.md`, `DECISIONS.md` (append-only) | `apps/**`, `packages/**`, `.github/workflows/release.yml`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `infra/certs/**`, `.env*` | `pnpm check`, `pnpm prod:smoke`, and `pnpm release:smoke` pass locally with pasted real output, per-host SNI certificate selection and `bootstrap-vps.sh` validation are asserted, and production `.env.production` variable names are reported |

### Command Runbook
- **Slice S1**: `Use neon-slice to execute Slice S1 from docs/specs/2026-12-05-tls-per-host/SPEC.md (verify with pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Review (independent, coordinator / fresh thread)**: `Use neon-review to audit the combined diff against docs/specs/2026-12-05-tls-per-host/SPEC.md and DECISIONS.md (verify with pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Fix (if Severity 1–2 > 0)**: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-05-tls-per-host/SPEC.md (test-first, verify with pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Ship (when Severity 1–2 = 0)**: `Use neon-ship to filter temporary files, update docs, and open a Draft PR.`
- **Merge & Cleanup (owner-gated, after PR ready)**: `Use neon-merge to merge into main, sync local, and clean up the worktree.`

## 9. Production `.env.production` Variable Names (derived from code, names only)
- **Required for Compose interpolation & Caddy** (`infra/docker-compose.prod.yml`, `infra/Caddyfile`, `infra/bootstrap-vps.sh`):
  `POSTGRES_PASSWORD`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `PORTAL_ORIGIN`, `GAME_ORIGIN_PATTERN`, `CATALOG_AD_PROVIDER`, `PORTAL_HOST`, `GAME_DOMAIN`, `CADDY_ALLOWED_IPS`, `CADDY_TRUSTED_PROXIES`
- **Required for `api`/`worker`/`game-edge`/`migrate` production runtime** (`packages/db/src/index.ts`, `packages/hosting/src/{origin,storage}.ts`, `apps/api/src/**`, `apps/worker/src/**`, `apps/game-edge/src/config.ts`, `apps/web/instrumentation-node.ts`):
  `DATABASE_URL`, `REDIS_URL`, `S3_ENDPOINT`, `S3_BUCKET`, `BETTER_AUTH_SECRET`, `GAME_JWT_PRIVATE_KEY`, `GAME_PREVIEW_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `ALERT_EMAIL`
- **Optional / feature-gated or defaulted**:
  `POSTGRES_USER`, `POSTGRES_DB`, `PORTAL_NAME`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `CATALOG_H5_PUBLISHER`, `CATALOG_H5_TEST`, `S3_REGION`, `S3_FORCE_PATH_STYLE`, `SDK_URL`, `MAX_BUILD_MB`, `BUILD_QUEUE_PREFIX`, `REVENUE_QUEUE_PREFIX`, `PLAYER_REDIS_PREFIX`, `EVENT_REF_SECRET`, `CADDY_ADDRESS`, `GP_SUBNET`, `GP_DYNAMIC_SUBNET`
- **Supplied by `infra/deploy.sh` or hardcoded in `infra/docker-compose.prod.yml` `environment:` (do not duplicate in `.env.production`)**:
  `GP_ENV_FILE`, `GP_TLS_DIR`, `GP_WEB_IMAGE`, `GP_SERVER_IMAGE`, `CADDY_PORT`, `CADDY_BIND`, `NODE_ENV`, `HOST`, `PORT`, `API_ORIGIN`, `AUTH_TRUSTED_PROXIES`, `GAME_EDGE_PORT`, `GAME_EDGE_TRUSTED_PROXIES`
