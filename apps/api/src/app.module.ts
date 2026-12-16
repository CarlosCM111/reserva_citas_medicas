import fs from 'node:fs';
import path from 'node:path';
import { Controller, Get, MiddlewareConsumer, Module, NestModule, Type } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { config, esQa } from './config';
import { pool } from './infra/db';
import { reloj } from './infra/reloj';
import { contexto, log } from './infra/log';
import { RegistroController } from './identidad/registro';
import { SesionesController } from './identidad/sesiones';
import { CelularController } from './identidad/celular';
import { RecuperacionController } from './identidad/recuperacion';
import { MfaController } from './identidad/mfa';
import { UsuariosController } from './identidad/usuarios';
import { PreferenciasController } from './identidad/preferencias';
import { ArcoController } from './identidad/arco';
import { CatalogoController } from './catalogo/catalogo';
import { ParametrosController } from './parametros/parametros';
import { AgendaController } from './agenda/agenda';
import { AuditoriaController } from './auditoria/auditoria';
import { extensiones } from './extensiones';
import { ReservasModule } from './reservas/modulo';

@Controller()
class SaludController {
  @Get('salud')
  async salud() {
    await pool.query('SELECT 1');
    return { estado: 'ok', modo: config.modo };
  }
}

/** Módulo QA: solo con MODO=qa y si la carpeta existe en el build (la etapa prod la elimina). */
function moduloQa(): Type[] {
  const ruta = path.join(__dirname, 'qa', 'qa.js');
  if (!esQa() || !fs.existsSync(ruta)) return [];
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return [require(ruta).QaModule];
}

@Module({
  imports: [...moduloQa(), ReservasModule, ...extensiones.modulos],
  controllers: [
    SaludController,
    RegistroController,
    SesionesController,
    CelularController,
    RecuperacionController,
    MfaController,
    UsuariosController,
    PreferenciasController,
    ArcoController,
    CatalogoController,
    ParametrosController,
    AgendaController,
    AuditoriaController,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(async (req: Request, res: Response, next: NextFunction) => {
        const correlacion = (req.headers['x-correlation-id'] as string) || randomUUID();
        res.setHeader('x-correlation-id', correlacion);
        const inicio = Date.now();
        res.on('finish', () => log.info('peticion', { metodo: req.method, ruta: req.path, estado: res.statusCode, ms: Date.now() - inicio, correlacion }));
        try {
          await reloj.refrescar(pool);
        } catch (e) {
          return next(e);
        }
        contexto.run({ correlacion }, () => next());
      })
      .forRoutes('*');
  }
}
