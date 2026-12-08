
ARG NPM_REGISTRY=https://registry.npmjs.org

FROM node:22.22.0-bookworm-slim AS deps
ARG NPM_REGISTRY
WORKDIR /app
COPY gateway/package.json gateway/package-lock.json ./
RUN npm config set registry ${NPM_REGISTRY} && npm ci --omit=dev

FROM node:22.22.0-bookworm-slim AS ui
ARG NPM_REGISTRY
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm config set registry ${NPM_REGISTRY} && npm ci --ignore-scripts
COPY index.html vite.config.ts tsconfig.json tsconfig.node.json ./
COPY src ./src
RUN npx vite build

FROM node:22.22.0-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata tini \
    && rm -rf /var/lib/apt/lists/*

ENV TZ=Asia/Shanghai
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules

COPY electron/backend ./electron/backend
COPY gateway/src ./gateway/src
COPY package.json ./

COPY --from=ui /app/dist ./gateway/public

ENV AGENTHUB_DATA_DIR=/data \
    AGENTHUB_HOST=0.0.0.0 \
    AGENTHUB_PROXY_PORT=9527 \
    AGENTHUB_ADMIN_PORT=9528

EXPOSE 9527 9528

RUN mkdir -p /data && chown node:node /data
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${AGENTHUB_ADMIN_PORT}/api/livez" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "node", "gateway/src/index.cjs"]
