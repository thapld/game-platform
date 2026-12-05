# Kinetic Play

HTML5 game portal with a localized catalog, browser-based game hosting, and the GPSDK.

## Local development

Use Node 24 LTS and pnpm 11.24.0. Install Docker with Compose, then run:

```sh
pnpm install --frozen-lockfile
cp .env.example .env
docker compose -f infra/docker-compose.dev.yml up -d --wait
pnpm db:migrate
pnpm --filter @gp/api seed:catalog
pnpm --filter @gp/sdk build
pnpm --filter @gp/game-edge seed
pnpm dev
```

| Service | Local address |
| --- | --- |
| Portal | http://localhost:3000 |
| API health | http://localhost:4000/health |
| Postgres | 127.0.0.1:55432 |
| Redis | 127.0.0.1:56379 |
| RustFS S3 API (console disabled) | http://localhost:9000 |
| Mailpit SMTP / inbox | 127.0.0.1:1025 / http://localhost:8025 |

English uses `/` and Vietnamese uses `/vi`. The theme control saves the selected theme in a cookie. `PORTAL_NAME` configures the displayed brand. The values in `.env.example` are for local development.

Generate migrations with `pnpm --filter @gp/db generate` after adding schema definitions under `packages/db/src/schema`. The catalog migration installs PostgreSQL `unaccent` and `pg_trgm` and maintains search indexes as titles, descriptions, and tags change.

The Stitch seed contains nine catalog entries. Neon Drift 2099 launches the Target Tap SDK demo. The other entries are catalog previews with no uploaded builds. `pnpm --filter @gp/api seed:catalog` inserts missing fixtures and keeps existing rows; in `NODE_ENV=production`, both seed scripts refuse to run unless `GP_SEED_FIXTURES=true` is explicitly set (production deployments instead run idempotent `bootstrap:categories` and `ensure:bucket` with zero demo data). For existing deployments, the owner-gated `purge:fixtures` script removes only the Stitch fixtures after `--dry-run` review; do not run it between `00:00` and `00:10` UTC (the daily stats rollup can deadlock it, failing closed with nothing deleted), and on `40P01` simply re-run it.

Development uses mock ads. For an approved staging site, set `CATALOG_AD_PROVIDER=h5`, `CATALOG_H5_PUBLISHER`, and `CATALOG_H5_TEST=true` before starting the portal. Google renders the ad creative and controls. The local creative covers mock and house placements, including the H5 unfilled fallback.

## Player accounts

Go to `/register`, then open the verification link in Mailpit at `http://localhost:8025`. Sign in at `/login`, manage the session at `/account`, or request a reset from the sign-in screen. Vietnamese versions use the `/vi` prefix. New accounts require confirmation that the player is at least 13. From `/account`, players can download their data as JSON or request deletion. A deletion request revokes sessions immediately, and the worker removes the account after 30 days.

Configure `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` to enable OAuth. Register `<PORTAL_ORIGIN>/api/auth/callback/google` as the callback URL. Production requires an HTTPS `PORTAL_ORIGIN`, a shared `BETTER_AUTH_SECRET` and `GAME_JWT_PRIVATE_KEY`, and an SMTP service that delivers verification and password-reset email. Set `API_ORIGIN` when building the portal so its auth rewrites target the API. `AUTH_TRUSTED_PROXIES` defaults to `loopback,uniquelocal` for Next.js/Caddy hops; set it to the deployed forwarding proxy IPs or CIDRs (including CDN/edge ranges) so auth and event rate limiting use client addresses.

Player profiles (`/profile`) track XP (`200 * level + 200` per level), achievements, favorites, and recent play sessions. Authenticated and guest `GPSDK` clients can also use cloud saves (`data`), `leaderboard`, and `banner` placements (shown only while gameplay is stopped). Studio analytics (`/studio`) and admin CSV revenue imports (`/admin`) split portal traffic 50/50 and `?ref=` studio referrals 100%, while [plugins/unity/README.md](plugins/unity/README.md) documents the Unity WebGL `.jslib`, C# wrapper, and CSP-clean template.

The SDK returns the signed user ID and username. A game backend verifies the RS256 token with `<PORTAL_ORIGIN>/.well-known/jwks.json` and checks the portal issuer, its own game ID as the audience, the `gp-game+jwt` token type, and expiry. Signing out ends the portal session and prevents further issuance. Already-issued game tokens expire after at most one hour.

The portal serves the browser SDK at `/sdk/v1.js` and public integration documentation at `/docs/sdk` (localized under `/vi/docs/sdk`). Game builds load from separate origins configured by the game-edge origin pattern.

## Studio and QA

A verified user can request a studio at `/studio` after accepting the publishing agreement. A user with the `qa` or `admin` role grants studio access from `/admin`. Approved studios manage each game at `/studio/games/<gameId>` (build history, cover art, metadata, `displayMode`, `prerollEnabled`, and `rewardedEnabled` playback settings) and submit builds through the 3-step upload wizard at `/studio/games/<gameId>/builds/new`. Build checks run in the BullMQ worker started by `pnpm dev`. After the automatic checks pass, the studio plays the private preview and submits the build for review. QA plays its own preview before publishing. Admins curate featured games and manage rollback or delisting at `/admin/featured`, and manage fallback creatives at `/admin/house-ads`. The QA report queue is at `/admin/reports`.

The API and build worker use the same Redis `REDIS_URL`, optional `BUILD_QUEUE_PREFIX`, and S3 bucket credentials. Set a shared `GAME_PREVIEW_SECRET` of at least 32 characters on the API and game-edge server in production. Preview URLs expire after 15 minutes and use a different origin for every build. Keep game assets relative to the build entry point so they load under the preview and published paths.

## Verification

```sh
pnpm check
pnpm --filter @gp/e2e exec playwright install chromium
pnpm e2e
pnpm visual
```

`pnpm check` runs lint, type checks, and Vitest. Run `pnpm db:migrate` first to prepare the Compose Postgres database for the catalog integration tests.

Playwright builds and starts the portal in production mode on port 3100 (with `ENABLE_DEV_PLAYER=true`), the API on 4100, game-edge on 8877, and the BullMQ worker. The email test uses Mailpit. The runner seeds a separate `game_platform_e2e` database and `game-builds-e2e` bucket. On an external Postgres instance, set `CATALOG_E2E_DATABASE_URL` to an existing database reserved for these fixtures.

Open `e2e/visual-report/index.html` for all 26 Stitch references and the comparisons for home, browse, game details, preroll, sign-in, register, forgot-password, Studio dashboard, Studio game details, Studio upload wizard, SDK docs, and QA at 1280px and 390px. Each comparison must meet the 12% pixel threshold. Set `VISUAL_MAX_DIFF_PERCENT` to override it. The comparison reroutes broken reference images to matching files from the local Stitch export when available.

## Production packaging

Run `pnpm prod:smoke` from the repository root. Docker, OpenSSL, ZIP and the Playwright Chromium install are required. The command builds both images, creates an isolated Compose project with temporary per-host portal and game certificates and a temporary database, validates `infra/bootstrap-vps.sh --validate-only`, verifies production containers refuse fixture seeding and start with 0 games, 0 studios, 7 categories, and an empty bucket, and runs the full Studio upload → QA publish → play smoke flow over HTTPS. It uses loopback port 2443 by default. Set `GP_SMOKE_PORT` to use another free port. The smoke flow verifies per-host SNI certificate selection, the portal, game origin, preroll, email registration and ZIP upload through Caddy.

Run `pnpm e2e --project=perf` to check the mobile home and game pages with Lighthouse CI over the local HTTPS Caddy stack and verify the browser SDK gzip budget. The Lighthouse budgets use the median of three measurements per page and measure script transfer bytes.

The production Compose file takes prebuilt `GP_WEB_IMAGE` and `GP_SERVER_IMAGE` tags. Build the web image with `PORTAL_ORIGIN` and `GAME_ORIGIN_PATTERN` build arguments so the SDK and game URLs match the runtime origins. Supply `GP_ENV_FILE` and the Compose interpolation environment with the production Postgres, Redis, RustFS, auth and SMTP settings. The TLS directory in `GP_TLS_DIR` must contain `portal.pem`, `portal-key.pem`, `game.pem`, and `game-key.pem`. Set `PORTAL_HOST`, `GAME_DOMAIN`, `CADDY_ALLOWED_IPS` and `CADDY_TRUSTED_PROXIES` for the deployment. On CentOS 7.9 (kernel 3.10), `postgres` sets `security_opt: ["seccomp:unconfined"]` so `initdb` succeeds under Docker 26's default seccomp profile (`DECISIONS.md` D36); all other services remain on the default seccomp profile.

Caddy publishes port 2443 and forwards the portal's `/api/*` routes and JWKS directly to Fastify. Next.js serves portal pages and the SDK, and game-edge serves the separate game domains. The worker records its heartbeat in Redis and checks the portal SDK, published game pages and their private RustFS manifests hourly. Set `ALERT_EMAIL` to receive one email after two consecutive failures and another only after recovery and a new failure sequence.

## Releases

`pnpm release:smoke` rehearses the release path with Docker on loopback. It deploys the first local image pair and verifies automatic rollback after a failed public health check and explicit rollback after a healthy rollout. It then runs the production browser smoke, including per-host SNI certificate verification and Studio upload.

The Release workflow runs after successful push CI on the current `main` commit. It publishes both images to GHCR as `sha-<commit>` and `latest`, and deployment selects the SHA tags. Before enabling VPS deployment, set up the GitHub `production` environment with the approved reviewers and the `VPS_HOST`, `VPS_PORT`, `VPS_USER`, `VPS_SSH_KEY`, and `VPS_KNOWN_HOSTS` secrets. Use `deploy` as the SSH user and pin the verified host key in `VPS_KNOWN_HOSTS`. Set the repository variable `GP_RELEASE_ENABLED=true` after the first deployment is approved. If GHCR pull access is private, sign in on the VPS as `deploy` with a read-only package credential before enabling deploy.

On the approved VPS, a root operator runs `infra/bootstrap-vps.sh <env-file> <portal-cert> <portal-key> <game-cert> <game-key> <deploy-public-key>`. The script reads `PORTAL_HOST` and `GAME_DOMAIN` from `<env-file>`, validates that each certificate is unexpired, matches its private key, and carries SANs covering `PORTAL_HOST` and `*.<GAME_DOMAIN>` respectively, and installs them into `/opt/gp/certs/` as `portal.pem`, `portal-key.pem`, `game.pem`, and `game-key.pem` (pass `--validate-only` before root execution to run those checks without modifying the host). This prepares `/opt/gp` and the deployment account. Docker and Compose are reused when available. An approved offline Docker RPM directory can be supplied as the seventh argument when Docker is missing. The environment file should use the Compose service names for `DATABASE_URL`, `REDIS_URL`, and `S3_ENDPOINT`, and provide the production origins, Cloudflare CIDRs, auth, storage, SMTP and Postgres settings. The script checks that port 2443 is available to the GP stack. Verify Cloudflare connectivity at first deployment.

Each run locks the GP release directory, pulls both SHA images and runs migrations before starting the services. Caddy must pass the external API health check. If data services or the new release fail to become healthy, `infra/deploy.sh` prints bounded `docker compose logs --tail` output for unhealthy services to stderr before rolling back or exiting. The workflow then runs a public browser smoke using `E2E_BASE_URL`. A failed rollout restores the previous image pair when available. A failed first release has its public services stopped. Rollback keeps the migrated database, so future migrations must remain compatible with the previous release. D27 defers VPS backups.
