# syntax=docker/dockerfile:1
# Worker de MediReserva (procesos programados y cola). Contexto: raíz del monorepo.
ARG NODE_IMAGEN=node:26-bookworm-slim
ARG NODE_PROD=node:26-alpine

FROM ${NODE_IMAGEN} AS deps
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/mensajes/package.json packages/mensajes/
COPY packages/dominio/package.json packages/dominio/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/simuladores/package.json apps/simuladores/
COPY apps/web/package.json apps/web/
COPY tests/api/package.json tests/api/
COPY tests/e2e/package.json tests/e2e/
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund -w @medireserva/mensajes -w @medireserva/dominio -w @medireserva/api -w @medireserva/worker

FROM deps AS build
COPY packages/mensajes packages/mensajes
COPY packages/dominio packages/dominio
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN npm run build -w @medireserva/mensajes -w @medireserva/dominio -w @medireserva/api -w @medireserva/worker

FROM build AS qa
ENV NODE_ENV=production MODO=qa
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD node -e "const t=+require('fs').readFileSync('/tmp/worker-vivo','utf8');process.exit(Date.now()-t<20000?0:1)"
CMD ["node", "apps/worker/dist/main.js"]

FROM ${NODE_PROD} AS deps-prod
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/mensajes/package.json packages/mensajes/
COPY packages/dominio/package.json packages/dominio/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/simuladores/package.json apps/simuladores/
COPY apps/web/package.json apps/web/
COPY tests/api/package.json tests/api/
COPY tests/e2e/package.json tests/e2e/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund -w @medireserva/mensajes -w @medireserva/dominio -w @medireserva/api -w @medireserva/worker

FROM ${NODE_PROD} AS prod
WORKDIR /app
ENV NODE_ENV=production MODO=prod
COPY --from=deps-prod --chown=node:node /app/node_modules ./node_modules
COPY --from=deps-prod /app/package.json ./
COPY --from=build --chown=node:node /app/packages/mensajes/package.json packages/mensajes/
COPY --from=build --chown=node:node /app/packages/mensajes/dist packages/mensajes/dist
COPY --from=build --chown=node:node /app/packages/dominio/package.json packages/dominio/
COPY --from=build --chown=node:node /app/packages/dominio/dist packages/dominio/dist
COPY --from=build --chown=node:node /app/apps/api/package.json apps/api/
COPY --from=build --chown=node:node /app/apps/api/dist apps/api/dist
COPY --from=build --chown=node:node /app/apps/worker/package.json apps/worker/
COPY --from=build --chown=node:node /app/apps/worker/dist apps/worker/dist
RUN rm -rf apps/api/dist/qa && find apps -name "*.map" -delete && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
USER node
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD node -e "const t=+require('fs').readFileSync('/tmp/worker-vivo','utf8');process.exit(Date.now()-t<20000?0:1)"
CMD ["node", "apps/worker/dist/main.js"]
