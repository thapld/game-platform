# Target Tap

Target Tap exercises the GPSDK loading, gameplay, happytime, heartbeat, and rewarded-ad flows. It uses the same iframe and CDN path as other hosted builds.

From the workspace root, start the development services, build the SDK, and seed the sample:

```sh
docker compose -f infra/docker-compose.dev.yml up -d --wait
pnpm --filter @gp/sdk build
pnpm --filter @gp/game-edge seed
pnpm dev
```

Open `http://localhost:3000/dev/player`. Click **Play sample game**, finish the mock preroll, then start a round. Tap the target to score or request a rewarded ad for five bonus points. The portal lists the SDK events it receives.

The Node game-edge server reads the build from RustFS (S3 API). The browser SDK build embeds `PORTAL_ORIGIN`, and the seed command inserts `SDK_URL` into the sample HTML. If either value changes, rebuild the SDK or reseed the sample as appropriate. Without a root `.env`, both commands use the defaults in `.env.example`. Playwright uses a separate RustFS bucket and SDK build.

To try the local SDK, open `http://g-sample.games.localhost:8787/demo/` directly. Append `?ad_error=unfilled` to simulate an unfilled ad, `?adblock=true` to simulate an ad blocker, or `?mute_audio=true` to start with muted settings. A debug panel records local events.
