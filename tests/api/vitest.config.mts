import { defineConfig } from 'vitest/config';

// Las pruebas de API comparten un solo stack con reloj simulado: corren en serie (R-13).
export default defineConfig({
  test: {
    include: ['specs/**/*.spec.ts'],
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 60_000,
    hookTimeout: 60_000,
    reporters: ['default', ['junit', { outputFile: 'resultados/junit-api.xml' }], ['json', { outputFile: 'resultados/resultados-api.json' }]],
  },
});
