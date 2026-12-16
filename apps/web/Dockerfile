# syntax=docker/dockerfile:1
# Web (Next.js, salida standalone). Contexto: raíz del monorepo.
# qa y prod usan el mismo build: la web no contiene /qa (vive en la API) y lee API_URL en ejecución.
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
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund -w @medireserva/mensajes -w @medireserva/web

FROM deps AS build
COPY packages/mensajes packages/mensajes
COPY apps/web apps/web
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build -w @medireserva/mensajes && npm run build -w @medireserva/web

FROM ${NODE_IMAGEN} AS qa
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD node -e "fetch('http://localhost:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

FROM ${NODE_PROD} AS prod
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD node -e "fetch('http://localhost:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]
