FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
COPY packages/host-bridge/package.json packages/host-bridge/
COPY packages/hosting/package.json packages/hosting/
COPY packages/protocol/package.json packages/protocol/
COPY packages/sdk/package.json packages/sdk/
COPY packages/ui-tokens/package.json packages/ui-tokens/
RUN --mount=type=cache,id=gp-pnpm,target=/pnpm-store,sharing=locked \
    pnpm install --frozen-lockfile --filter @gp/web... --filter @gp/sdk... --store-dir /pnpm-store
COPY apps/web apps/web
COPY packages packages
COPY tsconfig.base.json ./
ARG PORTAL_ORIGIN
ARG GAME_ORIGIN_PATTERN
ENV PORTAL_ORIGIN=${PORTAL_ORIGIN} GAME_ORIGIN_PATTERN=${GAME_ORIGIN_PATTERN} GP_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1 CATALOG_AD_PROVIDER=disabled
WORKDIR /app/apps/web
RUN node scripts/sync-sdk.mjs && ./node_modules/.bin/next build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
