# SPEC: CentOS 7 VPS Postgres seccomp workaround & deploy failure diagnostics

> Status: **Approved (design direction locked by coordinator; D36)**. Addresses Release run `47476495385` (commit `3ccdb2c`) failure on the CentOS 7.9 VPS (`DECISIONS.md` D28, D36).

## 1. Goal
Unblock production deployment on the CentOS 7.9 (kernel `3.10.0-1160`, Docker `26.1.4`, Compose `v2.27.1`) VPS by setting `security_opt: ["seccomp:unconfined"]` on the `postgres` service only in `infra/docker-compose.prod.yml`, while adding bounded unhealthy-service log diagnostics to `infra/deploy.sh` and an automated rendered-Compose assertion in `scripts/prod-smoke.mjs` so `seccomp:unconfined` never leaks to any other service.

## 2. Codebase Map & Top 3 Riskiest Files
```
infra/docker-compose.prod.yml Production stack (9 services: postgres, redis, rustfs, migrate, api, web, worker, game-edge, caddy)
infra/deploy.sh               SHA-based VPS release deploy, data-service wait, migrate/start, healthcheck & rollback
scripts/prod-smoke.mjs        Local Docker rehearsal for pnpm prod:smoke and pnpm release:smoke (--release)
README.md                     "Production packaging" and "Releases" operator documentation
DECISIONS.md                  Append-only architectural decision log (D1–D36)
CHANGELOG.md                  Release notes (≤3-line entry added at neon-ship)
.github/workflows/release.yml Read-only context (MUST NOT TOUCH): tars infra/{deploy.sh,docker-compose.prod.yml,Caddyfile} to VPS
```

Top 3 riskiest files (base `HEAD` commit `3ccdb2c`, 1-based lines):
1. `infra/docker-compose.prod.yml:29-40`: defines `services.postgres` (`image: postgres:16-alpine` at `:31`, `healthcheck` at `:38-40`) using Docker's default seccomp profile, which returns `EPERM` on kernel `3.10.0-1160` during `initdb` (`could not write to file "postmaster.pid": Operation not permitted` and `FATAL: could not write to file "pg_wal/xlogtemp.34": Operation not permitted`). Must scope `security_opt` strictly to `services.postgres` and never place it in `x-runtime` (`:3-9`) or `x-server` (`:11-20`).
2. `infra/deploy.sh:110-133`: runs `compose "$target" up -d --wait --wait-timeout 150 postgres redis rustfs` at `:110` under `set -euo pipefail` (`:2`) with no failure log output, so an unhealthy container exits silently with only Compose's generic `"container gp-postgres-1 is unhealthy"`. Adding diagnostics before exit/rollback at `:110` and `:125-132` must stay Bash 3.2/4.2-compatible, print no secrets, and never break rollback or alter exit code `1`.
3. `scripts/prod-smoke.mjs:28-29, 76-103, 135, 173`: builds the local Compose command with `-f infra/docker-compose.prod.yml -f <override>`, runs pre-boot checks (`verifyBootstrapValidation` at `:135`), and exercises the `deploy.sh` failure/rollback path at `:173`. Adding a rendered-Compose `seccomp` assertion must inspect `infra/docker-compose.prod.yml` directly (without the smoke override) so it tests the exact production manifest.

## 3. Design
- **`infra/docker-compose.prod.yml` (`services.postgres`, `:29-40`)**:
  - Add `security_opt: ["seccomp:unconfined"]` directly under `services.postgres` only, with a brief inline comment explaining that CentOS 7.9 (kernel `3.10.0-1160`) + Docker 26's default seccomp profile returns `EPERM` during `initdb` (`postmaster.pid` / `pg_wal`), referencing `D36` and noting it can be removed when the VPS upgrades off CentOS 7.
  - Keep `image: postgres:16-alpine` and the existing `healthcheck` (`<<: *health` + `pg_isready -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"`).
  - Leave `x-runtime`, `x-server`, and all other 8 services (`redis`, `rustfs`, `migrate`, `api`, `web`, `worker`, `game-edge`, `caddy`) untouched on Docker's default seccomp profile.
- **`infra/deploy.sh` (diagnostic improvement decision: YES, bounded unhealthy logs on failure)**:
  - Add a small helper `dump_unhealthy_logs <sha> <services...>` compatible with both CentOS 7 Bash 4.2 and macOS Bash 3.2:
    - Prints `compose "$sha" ps -a "$@" >&2 || true`.
    - Captures `ps_out=$(compose "$sha" ps -a --format '{{.Service}}|{{.State}}|{{.Health}}' "$@" 2>/dev/null || true)` and loops with `while IFS='|' read -r svc state health; do ... done <<< "$ps_out"`.
    - For each service where `state != running` or (`health` is non-empty and `health != healthy`), prints a header to stderr and runs `compose "$sha" logs --no-color --tail 40 "$svc" >&2 || true`.
    - If no service matched (for example, external `check_health` failed while containers still report healthy, or `--format` returned empty), falls back to `compose "$sha" logs --no-color --tail 20 "$@" >&2 || true`.
  - Guard the data-service wait at `:110`:
    - Wrap `compose "$target" up -d --wait --wait-timeout 150 postgres redis rustfs` in `if ! ...; then dump_unhealthy_logs "$target" postgres redis rustfs; exit 1; fi`.
  - Capture app-service diagnostics before rollback/stop at `:125-132`:
    - In the `else` branch of `if start_release;`, call `dump_unhealthy_logs "$target" api web worker game-edge caddy` **before** `restore "$current"` or `compose "$target" stop ...` so unhealthy logs are captured before containers are stopped or replaced. (`migrate` runs attached via `compose run --rm -T`, so its stderr already streams directly.)
  - Secret safety & rollback invariants: never runs `docker inspect`, `docker compose config`, or prints `.env.production`; every diagnostic command writes to stderr with `|| true` so it can never abort rollback or mask exit code `1`.
- **`scripts/prod-smoke.mjs` (rendered Compose assertion)**:
  - Add `verifyProdComposeSecurityOpt(envPath)` next to `verifyBootstrapValidation(envPath)` and invoke it for both `pnpm prod:smoke` and `pnpm release:smoke`.
  - Executes `docker compose --env-file <envPath> -f infra/docker-compose.prod.yml config --format json` (against `infra/docker-compose.prod.yml` directly, without the smoke override) and parses JSON to assert:
    1. `services.postgres.image === 'postgres:16-alpine'`.
    2. `services.postgres.security_opt` deep-equals `['seccomp:unconfined']`.
    3. `services.postgres.healthcheck?.test` is present and references `pg_isready`.
    4. Every other service in `services` (`redis`, `rustfs`, `migrate`, `api`, `web`, `worker`, `game-edge`, `caddy`) has no `security_opt` (`undefined` or empty array `[]`).
- **Docs & Decisions**:
  - `README.md` ("Production packaging" / "Releases"): add a concise note documenting the CentOS 7.9 (kernel 3.10) `seccomp:unconfined` setting scoped to `postgres` only (and that all other services stay on the default seccomp profile), plus that `infra/deploy.sh` dumps bounded logs for unhealthy services on failure.
  - `DECISIONS.md`: append `D36` (append-only, recorded during planning).
  - `CHANGELOG.md`: add a ≤3-line entry under `## Unreleased` during `neon-ship`.

## 4. Files Touched
- **Create**:
  - `docs/specs/2026-12-05-vps-postgres-seccomp/SPEC.md`
- **Modify**:
  - `infra/docker-compose.prod.yml`
  - `infra/deploy.sh`
  - `scripts/prod-smoke.mjs`
  - `README.md`
  - `DECISIONS.md` (append-only; `D36`)
  - `CHANGELOG.md` (≤3-line entry at `neon-ship`)
- **Deliberately untouched (`MUST NOT TOUCH`)**:
  - `apps/**`, `packages/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `.github/workflows/release.yml`, `infra/docker-compose.dev.yml`

## 5. Risks Ranked (high → low)
1. **Widened syscall surface for the `postgres` container (`seccomp:unconfined`)**. *Mitigation*: scoped strictly to `postgres` (never `x-runtime`/`x-server` or internet-facing services); `postgres` has no published host ports and is reachable only on the internal `backend` network (`infra/docker-compose.prod.yml:29-37`); enforced by the rendered-Compose JSON assertion in `scripts/prod-smoke.mjs`; documented as a CentOS 7 kernel 3.10 workaround to remove after OS upgrade.
2. **Failure diagnostic helper in `infra/deploy.sh` interfering with `set -euo pipefail`, Bash 4.2/3.2, or rollback**. *Mitigation*: avoid Bash 4.3+ constructs, guard every diagnostic command with `|| true`, write diagnostics to stderr, fall back to bounded `--tail 20` if `--format` returns no rows, check syntax with `bash -n infra/deploy.sh`, and rehearse automatic + explicit rollback in `pnpm release:smoke`.
3. **Accidental secret disclosure in deploy failure output**. *Mitigation*: limit diagnostics to `docker compose ps -a` and `docker compose logs --no-color --tail 40` (stdout/stderr only; never `docker inspect`, `docker compose config`, or env dumps).
4. **Local regression on modern kernels (macOS / Ubuntu)**. *Mitigation*: `seccomp:unconfined` is a no-op / harmless on modern kernels; verified locally with full `pnpm prod:smoke` and `pnpm release:smoke`.

## 6. Test Plan & Focused Toolsets
- `<TEST_CMD>`: `pnpm check` (lint + typecheck + unit/integration tests across all workspaces).
- **Rendered Compose security-opt assertion**: `verifyProdComposeSecurityOpt(envFile)` in `scripts/prod-smoke.mjs` renders `infra/docker-compose.prod.yml` via `docker compose --env-file <envFile> -f infra/docker-compose.prod.yml config --format json` (without smoke overrides) and asserts `postgres` uses `postgres:16-alpine`, `security_opt: ["seccomp:unconfined"]`, and `pg_isready` healthcheck, while all other services have empty/unset `security_opt`.
- **Local Docker rehearsals**:
  - `pnpm prod:smoke`: runs `verifyBootstrapValidation`, `verifyProdComposeSecurityOpt`, starts the full production Compose stack on loopback, and runs Playwright `production.spec.ts`.
  - `pnpm release:smoke`: runs `verifyBootstrapValidation`, `verifyProdComposeSecurityOpt`, exercises `infra/deploy.sh` (initial deploy, failed deploy with diagnostic stderr + automatic rollback, replacement deploy, explicit rollback), and runs Playwright `production.spec.ts`.
- **Static checks**: `bash -n infra/deploy.sh` and `pnpm exec eslint scripts/prod-smoke.mjs`.
- **Focused toolsets**: local CLI + Docker + headless Playwright via `pnpm prod:smoke` / `pnpm release:smoke` only; no live browser MCP, no VPS SSH, no GitHub/Cloudflare access.

## 7. What We Will NOT Do
- No `security_opt` changes on any service other than `postgres`, and no changes to `infra/docker-compose.dev.yml`.
- No Postgres image upgrade/downgrade (keep `postgres:16-alpine`) and no changes to its `pg_isready` healthcheck or timeouts.
- No custom seccomp JSON profile authoring or maintenance.
- No changes to `apps/**`, `packages/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, or `.github/workflows/release.yml`.
- No SSH to the VPS, no touching `/opt/tami` or `/opt/saltline`, no GitHub secrets/variables/environment changes, and no Cloudflare DNS/rule changes.

## 8. Execution Mode & Slices
Single sequential slice executed via `neon-slice` on worktree/branch `vps-postgres-seccomp`:

| Slice | Owns | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|
| **S1** | `infra/docker-compose.prod.yml`, `infra/deploy.sh`, `scripts/prod-smoke.mjs`, `README.md` (with `docs/specs/2026-12-05-vps-postgres-seccomp/SPEC.md` and `DECISIONS.md` already written in planning) | `apps/**`, `packages/**`, `packages/db/migrations/**`, `pnpm-lock.yaml`, `design/stitch/**`, `infra/certs/**`, `.env*`, `.github/workflows/release.yml`, `infra/docker-compose.dev.yml` | `bash -n infra/deploy.sh`, `pnpm exec eslint scripts/prod-smoke.mjs`, `pnpm check`, `pnpm prod:smoke`, and `pnpm release:smoke` all pass locally with pasted real output; rendered `infra/docker-compose.prod.yml` JSON is asserted to set `security_opt: ["seccomp:unconfined"]` on `postgres` only (keeping `postgres:16-alpine` and `pg_isready` healthcheck); `infra/deploy.sh` prints bounded unhealthy-service logs on failure without breaking rollback |

### Command Runbook
- **Slice S1**: `Use neon-slice to execute Slice S1 from docs/specs/2026-12-05-vps-postgres-seccomp/SPEC.md (verify with bash -n infra/deploy.sh && pnpm exec eslint scripts/prod-smoke.mjs && pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Review (fresh thread, `Gemini 4 Neon · HIGH`, or allowlisted fallback)**: `Use neon-review to audit the combined diff against docs/specs/2026-12-05-vps-postgres-seccomp/SPEC.md and DECISIONS.md (verify with bash -n infra/deploy.sh && pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Fix (if Severity 1–2 > 0, then re-run `neon-review` in a fresh thread)**: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-05-vps-postgres-seccomp/SPEC.md (test-first, verify with bash -n infra/deploy.sh && pnpm check && pnpm prod:smoke && pnpm release:smoke).`
- **Escalate (if 2 consecutive identical failures / oscillation or >3 review/fix rounds)**: stop patching, re-check `docs/specs/2026-12-05-vps-postgres-seccomp/SPEC.md`, and run `/boost Fix <bug summary> at <file:line>; repro: <repro>; verify with pnpm check && pnpm prod:smoke && pnpm release:smoke` (or `neon-handoff` + `neon-plan` after 3 rounds).
- **Ship (when Severity 1–2 = 0)**: `Use neon-ship to filter temporary files, update CHANGELOG.md, and open a Draft PR.`
- **Merge & Cleanup (owner-gated, after PR ready)**: `Use neon-merge to merge into main, sync local, and clean up the worktree.`
