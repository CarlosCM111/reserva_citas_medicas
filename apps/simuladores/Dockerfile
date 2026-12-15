# syntax=docker/dockerfile:1
# Simuladores de terceros (solo QA; no tiene imagen de producción).
FROM node:26-bookworm-slim AS build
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
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund -w @medireserva/simuladores
COPY apps/simuladores apps/simuladores
RUN npm run build -w @medireserva/simuladores

FROM build AS qa
ENV NODE_ENV=production PUERTO=4100
EXPOSE 4100
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD node -e "fetch('http://localhost:4100/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/simuladores/dist/main.js"]
