# syntax=docker/dockerfile:1
# API de MediReserva. Contexto de construcción: raíz del monorepo.
# Objetivos: qa (con /qa/reloj y simuladores) y prod (sin módulo QA, usuario no root, sin herramientas de compilación).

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

# ---------- QA: incluye el módulo QA (reloj simulado, reinicio, semilla)
FROM build AS qa
ENV NODE_ENV=production MODO=qa PUERTO=4000
EXPOSE 4000
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD node -e "fetch('http://localhost:4000/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/main.js"]

# ---------- Dependencias de producción para Alpine (binarios nativos musl)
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
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund -w @medireserva/mensajes -w @medireserva/dominio -w @medireserva/api \
 && rm -rf /root/.npm

# ---------- Producción: sin carpeta qa (el endpoint /qa/reloj no existe), usuario no root
FROM ${NODE_PROD} AS prod
WORKDIR /app
ENV NODE_ENV=production MODO=prod PUERTO=4000
COPY --from=deps-prod --chown=node:node /app/node_modules ./node_modules
COPY --from=deps-prod /app/package.json ./
COPY --from=build --chown=node:node /app/packages/mensajes/package.json packages/mensajes/
COPY --from=build --chown=node:node /app/packages/mensajes/dist packages/mensajes/dist
COPY --from=build --chown=node:node /app/packages/dominio/package.json packages/dominio/
COPY --from=build --chown=node:node /app/packages/dominio/dist packages/dominio/dist
COPY --from=build --chown=node:node /app/apps/api/package.json apps/api/
COPY --from=build --chown=node:node /app/apps/api/dist apps/api/dist
RUN rm -rf apps/api/dist/qa && find apps/api/dist -name "*.map" -delete && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD node -e "fetch('http://localhost:4000/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/main.js"]
