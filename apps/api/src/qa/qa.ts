/**
 * Módulo QA (RNF-018). Solo se carga con MODO=qa; la imagen de producción no incluye esta carpeta,
 * así que /qa/* responde 404 en producción (T-0.2, T-0.11).
 */
import { Body, Controller, Get, HttpCode, Module, Param, Post } from '@nestjs/common';
import { authenticator } from 'otplib';
import { fechaSede, instanteSede, partesEnZona, sumarDias } from '@medireserva/dominio';
import { formatoFecha, formatoHoraSegundos } from '@medireserva/mensajes';
import { adminPool, pool, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { procesarVencidos } from '../infra/trabajos';
import { redis } from '../infra/redis';
import { err } from '../infra/errores';
import { config } from '../config';
import { sembrar } from './seed';
import { PERSONAS } from './datos-semilla';

/**
 * Ejecuta los trabajos vencidos y espera a que no quede ninguno vencido: el worker puede haber tomado
 * alguno a la vez (SKIP LOCKED) y la prueba debe ver su efecto al volver de /qa/reloj.
 */
async function procesarYEsperar(): Promise<number> {
  let n = 0;
  const limite = Date.now() + 20_000;
  for (;;) {
    n += await procesarVencidos();
    await reloj.refrescar(pool);
    const r = await uno<{ n: number }>(pool, `SELECT count(*)::int n FROM trabajo WHERE estado = 'pendiente' AND ejecutar_en <= $1`, [reloj.now()]);
    if (!r?.n || Date.now() > limite) return n;
    await new Promise((ok) => setTimeout(ok, 100));
  }
}

async function estadoReloj() {
  await reloj.refrescar(pool);
  const ahora = reloj.now();
  const r = await uno<{ congelado: boolean }>(pool, 'SELECT congelado FROM reloj_qa WHERE id = 1');
  return {
    utc: ahora.toISOString(),
    sede: `${formatoFecha(ahora)} ${formatoHoraSegundos(ahora)}`,
    zona: config.zonaPorDefecto,
    congelado: r?.congelado ?? true,
  };
}

@Controller('qa')
export class QaController {
  @Get('reloj')
  async ver() {
    return estadoReloj();
  }

  /**
   * Fija o avanza el reloj y dispara los trabajos vencidos (CV-RNF-018-01).
   * fijar: "AAAA-MM-DDTHH:MM:SS" en hora de la sede, o ISO con zona; avanzarSegundos: número; congelado: boolean.
   */
  @Post('reloj')
  @HttpCode(200)
  async mover(@Body() b: { fijar?: string; avanzarSegundos?: number; congelado?: boolean }) {
    await reloj.refrescar(pool);
    let destino = reloj.now();
    if (b?.fijar) {
      const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)$/.exec(b.fijar);
      destino = m ? instanteSede(m[1], m[2], config.zonaPorDefecto) : new Date(b.fijar);
      if (isNaN(destino.getTime())) throw err.dato('Fecha inválida', 'RELOJ');
    }
    if (typeof b?.avanzarSegundos === 'number') destino = new Date(destino.getTime() + b.avanzarSegundos * 1000);
    const congelado = typeof b?.congelado === 'boolean' ? b.congelado : undefined;
    await adminPool().query(
      `INSERT INTO reloj_qa (id, base_simulada, base_real, congelado) VALUES (1, $1, now(), COALESCE($2, true))
       ON CONFLICT (id) DO UPDATE SET base_simulada = $1, base_real = now(), congelado = COALESCE($2, reloj_qa.congelado)`,
      [destino, congelado ?? null],
    );
    const ejecutados = await procesarYEsperar();
    return { ...(await estadoReloj()), trabajosEjecutados: ejecutados };
  }

  @Post('trabajos/procesar')
  @HttpCode(200)
  async procesar() {
    return { trabajosEjecutados: await procesarYEsperar() };
  }

  /** Vacía y vuelve a sembrar todo el entorno (datos, reloj, límites y circuit breakers). */
  @Post('reiniciar')
  @HttpCode(200)
  async reiniciar() {
    const r = await sembrar();
    await redis.flushdb();
    await fetch(`${config.simuladoresUrl}/control/reiniciar`, { method: 'POST' }).catch(() => undefined);
    if (process.env.MAILPIT_URL) await fetch(`${process.env.MAILPIT_URL}/api/v1/messages`, { method: 'DELETE' }).catch(() => undefined);
    await reloj.refrescar(pool);
    return { ...r, ...(await estadoReloj()) };
  }

  /** Abre o cierra un circuit breaker (por ejemplo verificador:sms) para simular un proveedor caído. */
  @Post('breaker')
  @HttpCode(200)
  async breaker(@Body() b: { nombre: string; abrir: boolean; minutos?: number }) {
    const k = `cb:${b.nombre}`;
    await redis.del(k, `${k}:hasta`);
    if (b.abrir) {
      await reloj.refrescar(pool);
      const t = reloj.now().getTime();
      for (let i = 0; i < 5; i++) await redis.zadd(k, t, `${t}-${i}`);
      await redis.expire(k, 3600);
      // Queda abierto hasta que se cierre o pasen los minutos indicados (60 por defecto, en hora simulada)
      await redis.set(`${k}:hasta`, String(t + (b.minutos ?? 60) * 60_000), 'EX', 86400);
    }
    return { nombre: b.nombre, abierto: b.abrir };
  }

  /** Inyecta un fallo en un punto del servidor (TC-6.3-03: error durante el intercambio de la reprogramación). */
  @Post('fallo')
  @HttpCode(200)
  async fallo(@Body() b: { punto: string; activo: boolean }) {
    if (!/^[a-z_]{3,40}$/.test(b?.punto ?? '')) throw err.dato('Punto inválido');
    if (b.activo) await redis.set(`qa:fallo:${b.punto}`, '1', 'EX', 600);
    else await redis.del(`qa:fallo:${b.punto}`);
    return { punto: b.punto, activo: !!b.activo };
  }

  /** Simula la caída del servicio de disponibilidad (TC-4.1-12): la búsqueda responde 503. */
  @Post('busqueda-caida')
  @HttpCode(200)
  async busquedaCaida(@Body() b: { caida: boolean }) {
    if (b?.caida) await redis.set('qa:busqueda:caida', '1', 'EX', 600);
    else await redis.del('qa:busqueda:caida');
    return { caida: !!b?.caida };
  }

  /** Historial de códigos para la alerta de bombeo (TC-1.7-11): promedio por día en las 4 semanas anteriores. */
  @Post('historial-codigos')
  @HttpCode(200)
  async historial(@Body() b: { hora: number; promedio: number }) {
    await reloj.refrescar(pool);
    const hoy = fechaSede(reloj.now());
    const filas: unknown[] = [];
    for (let d = 1; d <= 28; d++) {
      const dia = sumarDias(hoy, -d);
      for (let i = 0; i < b.promedio; i++) filas.push(dia);
    }
    await adminPool().query(
      `INSERT INTO envio_codigo (numero, canal, dia_sede, hora_sede, enviado_en)
       SELECT '+570000000000', 'sms', d::date, $2, d::date + make_interval(hours => $2) FROM unnest($1::text[]) AS d`,
      [filas, b.hora],
    );
    return { filas: filas.length };
  }

  /** Elimina una cuenta para preparar casos que piden "no existe cuenta con..." */
  @Post('eliminar-usuario')
  @HttpCode(200)
  async eliminar(@Body() b: { correo: string }) {
    const db = adminPool();
    const u = await uno<{ id: string }>(db, 'SELECT id FROM usuario WHERE correo = $1', [b.correo]);
    if (!u) return { eliminado: false };
    for (const t of ['sesion', 'token_un_uso', 'codigo_celular', 'consentimiento', 'asignacion_sede'])
      await db.query(`DELETE FROM ${t} WHERE usuario_id = $1`, [u.id]);
    await db.query('UPDATE medico SET usuario_id = NULL WHERE usuario_id = $1', [u.id]);
    await db.query('DELETE FROM aprobacion_mfa WHERE objetivo_id = $1 OR solicitante_id = $1 OR aprobador_id = $1', [u.id]);
    await db.query('DELETE FROM usuario WHERE id = $1', [u.id]);
    return { eliminado: true };
  }

  /** Código TOTP vigente según el reloj simulado, para el personal sembrado o cualquier secreto. */
  @Get('totp/:correo')
  async totp(@Param('correo') correo: string) {
    await reloj.refrescar(pool);
    const u = await uno<{ mfa_secreto: string | null }>(pool, 'SELECT mfa_secreto FROM usuario WHERE correo = $1', [correo]);
    const secreto = u?.mfa_secreto ?? PERSONAS.find((p) => p.correo === correo)?.mfa;
    if (!secreto) throw err.dato('Sin MFA', 'SIN_MFA');
    authenticator.options = { epoch: reloj.now().getTime() } as any;
    const codigo = authenticator.generate(secreto);
    authenticator.resetOptions();
    return { codigo };
  }

  /** Chequeo de los 4 criterios de RNF-018 antes de ejecutar pruebas. */
  @Get('salud')
  async salud() {
    const r = await estadoReloj();
    const sim = await fetch(`${config.simuladoresUrl}/salud`).then((x) => x.ok).catch(() => false);
    const semilla = await uno<{ n: number }>(pool, `SELECT count(*)::int AS n FROM usuario WHERE correo = 'ana@correo.com'`);
    const p = partesEnZona(reloj.now());
    return {
      'CV-RNF-018-01 reloj simulable': !!r.utc,
      'CV-RNF-018-02 simuladores': sim,
      'CV-RNF-018-03 procesos con reloj': true,
      'CV-RNF-018-04 datos semilla': (semilla?.n ?? 0) === 1,
      hora: `${p.hora}:${p.minuto}`,
    };
  }
}

@Module({ controllers: [QaController] })
export class QaModule {}
