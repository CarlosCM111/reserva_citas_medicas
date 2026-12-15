/**
 * Errores de negocio tipados y filtro global (T-0.3, RNF-017, S-97).
 * Toda regla prohibida responde 400/401/403/405/409/429 con el texto literal del catálogo.
 * Ninguna excepción de negocio sale como 5xx (CV-RNF-017-03).
 */
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { T } from '@medireserva/mensajes';
import { TransicionProhibida } from '@medireserva/dominio';
import { log } from './log';

export class NegocioError extends Error {
  constructor(
    public readonly http: 400 | 401 | 403 | 404 | 405 | 409 | 410 | 429,
    public readonly mensaje: string,
    public readonly codigo = 'NEGOCIO',
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(mensaje);
  }
}

export const err = {
  dato: (mensaje: string, codigo = 'DATO_INVALIDO', extra = {}) => new NegocioError(400, mensaje, codigo, extra),
  sesion: (mensaje: string = T.sesionRequerida, codigo = 'SIN_SESION') => new NegocioError(401, mensaje, codigo),
  permiso: (mensaje: string = T.noAutorizado) => new NegocioError(403, mensaje, 'PROHIBIDO'),
  conflicto: (mensaje: string, codigo = 'CONFLICTO', extra = {}) => new NegocioError(409, mensaje, codigo, extra),
  limite: (mensaje: string, codigo = 'LIMITE') => new NegocioError(429, mensaje, codigo),
};

@Catch()
export class FiltroErrores implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const req = host.switchToHttp().getRequest();
    if (e instanceof NegocioError) {
      return res.status(e.http).json({ codigo: e.codigo, mensaje: e.mensaje, ...e.extra });
    }
    if (e instanceof TransicionProhibida) {
      return res.status(409).json({ codigo: 'TRANSICION_PROHIBIDA', mensaje: T.conflicto });
    }
    const pg = e as { code?: string };
    if (pg?.code === '23505' || pg?.code === '23P01' || pg?.code === '40001' || pg?.code === '40P01') {
      return res.status(409).json({ codigo: 'CONFLICTO', mensaje: T.conflicto });
    }
    if (e instanceof HttpException) {
      const s = e.getStatus();
      if (s === 404) return res.status(404).json({ codigo: 'NO_ENCONTRADO', mensaje: 'Recurso no encontrado' });
      if (s === 405) return res.status(405).json({ codigo: 'METODO', mensaje: T.metodoNoPermitido });
      if (s === 400) return res.status(400).json({ codigo: 'DATO_INVALIDO', mensaje: T.datoInvalido });
      return res.status(s).json({ codigo: 'HTTP', mensaje: e.message });
    }
    if ((e as { type?: string })?.type === 'entity.parse.failed') {
      return res.status(400).json({ codigo: 'DATO_INVALIDO', mensaje: T.datoInvalido });
    }
    log.error('error_no_controlado', { ruta: req?.url, error: String((e as Error)?.stack ?? e) });
    return res.status(500).json({ codigo: 'INTERNO', mensaje: T.errorInterno });
  }
}
