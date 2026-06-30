# AgenticDrafting — Node server (npm workspaces: server + web).
#
# Multi-stage: build compiles web (Vite -> web/dist) and server (tsc ->
# server/dist); runtime runs `node server/dist/index.js` on :3000, which also
# serves the built web/dist static assets (SPA). Server runtime deps are all in
# `dependencies` (build tools are devDependencies), so a prod-only install is
# enough. dist/ is gitignored, so it must be built inside the image.

FROM node:22-slim AS build
WORKDIR /app

# Install deps first (cacheable). Copy all workspace package.json files so npm
# ci can resolve the workspace layout before the source arrives.
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci

# Source + build (web -> web/dist, server -> server/dist).
COPY . .
RUN npm run build

FROM node:22-slim AS runtime
WORKDIR /app

# Prod deps for the server workspace only (root has no prod deps; web is built
# to static assets and not needed at runtime). If this errors or pulls web deps,
# fall back to: `npm ci --omit=dev`.
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci --omit=dev --workspace=server --include-workspace-root

# Built artifacts.
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist

ENV PORT=3000
EXPOSE 3000
CMD ["node", "server/dist/index.js"]