# Changelog

## Unreleased — v1.1 Wave 1
- Added isolated game origins, a production game-edge server, and a stable portal URL for the browser SDK.
- Switched local and CI storage to RustFS and streamed Studio ZIP uploads through the API.
- Added SDK account linking, the disable-chat setting, game error capture, and launch-time analytics.

## Unreleased — Portal MVP (S0–S9)
- Built the bilingual (`en`/`vi`) Next.js portal, Fastify API, Better Auth + RS256 JWKS game tokens, MinIO/R2 `game-edge` hosting, and BullMQ build/stats/revenue workers.
- Implemented `GPSDK` and `host-bridge` (`MessageChannel` handshake, mock/H5/house ads, achievements/XP, cloud saves, leaderboards, and gameplay-gated banners) plus the Unity WebGL plugin and template.
- Hardened session-validated event rate limits, trusted-proxy IP handling, POST auth forms, and cold production `next build && next start` E2E + Stitch visual verification.
