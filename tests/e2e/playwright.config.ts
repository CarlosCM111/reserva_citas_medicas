import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright sobre el stack de Docker Compose (sección 11.6 del plan).
 * Los casos comparten un reloj simulado: corren en serie dentro de cada stack (R-13).
 */
const CI = !!process.env.CI;
// El stack de Compose sirve HTTP en nombres internos (web:3000): se apaga la actualización automática a HTTPS
// de Chromium y Firefox, que no aplica en este entorno de prueba (en AWS hay TLS real, RNF-003).
const chromiumHttp = { launchOptions: { args: ['--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,HttpsFirstModeV2ForTypicallySecureUsers'] } };
const firefoxHttp = { launchOptions: { firefoxUserPrefs: { 'dom.security.https_first': false, 'dom.security.https_first_pbm': false, 'dom.security.https_only_mode': false } } };
export default defineConfig({
  testDir: './specs',
  outputDir: './resultados/artefactos',
  fullyParallel: false,
  workers: 1,
  retries: CI ? 2 : 0,
  timeout: 60_000,
  expect: { timeout: 7_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: './resultados/reporte', open: 'never' }],
    ['junit', { outputFile: './resultados/junit-e2e.xml' }],
    ['./fixtures/reportero-evidencias.ts'],
  ],
  use: {
    baseURL: process.env.WEB_URL ?? 'http://localhost:3000',
    locale: 'es-CO',
    timezoneId: 'America/Bogota',
    trace: CI ? 'on-first-retry' : 'retain-on-failure',
    // Fase 5 (EVIDENCIA=1): captura de pantalla de cada caso, también de los que pasan
    screenshot: process.env.EVIDENCIA ? 'on' : 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 }, ...chromiumHttp } },
    { name: 'movil-360', use: { ...devices['Pixel 7'], viewport: { width: 360, height: 800 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, ...chromiumHttp } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], ...firefoxHttp } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'movil-ios', use: { ...devices['iPhone 13'] } },
  ],
});
