#!/usr/bin/env bash
# Punto de entrada del contenedor de Playwright: instala dependencias de la prueba (volumen propio de node_modules),
# compila el paquete de mensajes y ejecuta "playwright test" con los argumentos recibidos.
set -euo pipefail
cd /repo
npm ci --no-audit --no-fund -w @medireserva/e2e -w @medireserva/mensajes > /dev/null
npm run build -w @medireserva/mensajes > /dev/null
cd /repo/tests/e2e
exec npx playwright test "$@"
