import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { FiltroErrores } from './infra/errores';
import { migrar } from './infra/migraciones';
import { log } from './infra/log';
import { config } from './config';
import './runtime';

async function main() {
  await migrar();
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  const http = app.getHttpAdapter().getInstance();
  // Detrás de CloudFront/ALB (o del proxy de la web en QA) la IP del cliente llega en X-Forwarded-For
  // En QA se confía en la cabecera para simular IP distintas en las pruebas; en producción solo en el salto del ALB.
  http.set('trust proxy', config.modo === 'qa' ? true : Number(process.env.SALTOS_PROXY ?? 1));
  http.disable('x-powered-by');
  app.use(cookieParser());
  app.use((_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useGlobalFilters(new FiltroErrores());
  app.enableShutdownHooks();
  await app.listen(config.puerto, '0.0.0.0');
  log.info('api_lista', { puerto: config.puerto, modo: config.modo });
}

main().catch((e) => {
  log.error('api_no_inicio', { error: String(e?.stack ?? e) });
  process.exit(1);
});
