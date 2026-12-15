# syntax=docker/dockerfile:1
# Imagen de las pruebas de API (Vitest) y del harness de concurrencia. Contexto: raíz del monorepo.
FROM node:24-bookworm-slim AS pruebas-api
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
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund -w @medireserva/mensajes -w @medireserva/dominio -w @medireserva/pruebas-api
COPY packages/mensajes packages/mensajes
COPY packages/dominio packages/dominio
RUN npm run build -w @medireserva/mensajes -w @medireserva/dominio
COPY tests/api tests/api
WORKDIR /app/tests/api
CMD ["npx", "vitest", "run"]
