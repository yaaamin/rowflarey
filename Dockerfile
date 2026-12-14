# syntax=docker/dockerfile:1

ARG BUN_VERSION=1.4.3
FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION} AS build-bun
FROM oven/bun:${BUN_VERSION} AS target-bun

# workerd needs glibc, so use Debian rather than Alpine.
# The build output is plain JS, so build once on the native platform.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=build-bun /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build:docker

FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY --from=target-bun /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data
COPY package.json ./
COPY --from=dependencies /app/node_modules ./node_modules
COPY docker/server.mjs ./docker/server.mjs
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/api/config').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "docker/server.mjs"]
