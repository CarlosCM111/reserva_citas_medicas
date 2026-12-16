/**
 * seed:qa (T-0.5, RNF-018 CV-04): deja la base en el estado de la sección 14.3 y el reloj en
 * martes 15/12/2026 10:00:00 de la sede. Idempotente: vacía las tablas y vuelve a sembrar.
 */
import { hash } from '@node-rs/argon2';
import { instanteSede, parametrosPorDefecto, sumarDias, fechaSede } from '@medireserva/dominio';
import { adminPool } from '../infra/db';
import { uuid7 } from '../infra/util';
import { OPCIONES_ARGON } from '../identidad/registro';
import { EPS_SEMILLA, ESPECIALIDADES, FESTIVOS, MANTENIMIENTO, MEDICOS_SIN_CUENTA, PERSONAS, RELOJ_INICIAL, SEDES, TARIFAS } from './datos-semilla';
import { config } from '../config';

const TABLAS = [
  'trabajo',
  'monitoreo',
  'alerta',
  'contador_fallos',
  'envio_codigo',
  'codigo_celular',
  'token_un_uso',
  'sesion',
  'consentimiento',
  'aprobacion_mfa',
  'turno',
  'plantilla_horario',
  'tarifa',
  'festivo',
  'mantenimiento',
  'medico_especialidad_sede',
  'medico',
  'asignacion_sede',
  'sede_ip',
  'usuario',
  'especialidad',
  'sede',
  'parametro_conjunto',
  'bandera_funcionalidad',
  'auditoria',
];

/** Tablas que agregan los incrementos siguientes (se vacían si existen). */
export const TABLAS_EXTRA: string[] = ['solicitud_arco', 'reporte_sin_registrar', 'anulacion_eps', 'convenio_eps', 'eps', 'conciliacion', 'notificacion', 'reembolso', 'evento_pasarela', 'pago', 'cita', 'retencion', 'suspension', 'bloqueo', 'cierre_sede'];

export async function sembrar(): Promise<{ reloj: string }> {
  const db = adminPool();
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const existentes = (await c.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows.map((r) => r.tablename);
    const vaciar = [...TABLAS_EXTRA, ...TABLAS].filter((t) => existentes.includes(t) || t === 'auditoria');
    // El worker puede tener un trabajo en curso: si el TRUNCATE espera su bloqueo, las consultas del propio trabajo
    // quedan en cola detrás del TRUNCATE (bloqueo mutuo). Con lock_timeout se cede, el trabajo termina y se reintenta.
    for (let intento = 1; ; intento++) {
      await c.query('SAVEPOINT vaciar');
      try {
        await c.query("SET LOCAL lock_timeout = '1500ms'");
        await c.query(`TRUNCATE ${vaciar.join(', ')} RESTART IDENTITY CASCADE`);
        break;
      } catch (e) {
        await c.query('ROLLBACK TO SAVEPOINT vaciar');
        if ((e as { code?: string }).code !== '55P03' || intento >= 20) throw e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    await c.query("SET LOCAL lock_timeout = 0");

    const ahora = instanteSede(RELOJ_INICIAL.fecha, RELOJ_INICIAL.hora, RELOJ_INICIAL.zona);
    await c.query(
      `INSERT INTO reloj_qa (id, base_simulada, base_real, congelado) VALUES (1, $1, now(), true)
       ON CONFLICT (id) DO UPDATE SET base_simulada = $1, base_real = now(), congelado = true`,
      [ahora],
    );
    await c.query('INSERT INTO parametro_conjunto (version, valores, creado_en) VALUES (12, $1, $2)', [JSON.stringify(parametrosPorDefecto()), ahora]);
    await c.query(`INSERT INTO bandera_funcionalidad (nombre, activa, entorno, cambiado_en) VALUES ('gestion_citas_afectadas', true, $1, $2)`, [config.entorno, ahora]);

    const sedeId: Record<string, string> = {};
    for (const s of SEDES) {
      sedeId[s.clave] = uuid7();
      await c.query('INSERT INTO sede (id, nombre, direccion, ciudad, zona_iana) VALUES ($1,$2,$3,$4,$5)', [sedeId[s.clave], s.nombre, s.direccion, s.ciudad, s.zona]);
      for (const ip of s.ips) await c.query('INSERT INTO sede_ip (id, sede_id, cidr, creado_en) VALUES ($1,$2,$3,$4)', [uuid7(), sedeId[s.clave], ip, ahora]);
    }
    const espId: Record<string, string> = {};
    for (const e of ESPECIALIDADES) {
      espId[e] = uuid7();
      await c.query('INSERT INTO especialidad (id, nombre) VALUES ($1,$2)', [espId[e], e]);
    }
    for (const t of TARIFAS) {
      await c.query('INSERT INTO tarifa (id, especialidad_id, sede_id, valor, vigente_desde) VALUES ($1,$2,$3,$4,$5)', [uuid7(), espId[t.especialidad], sedeId[t.sede], t.valor, t.desde]);
    }
    for (const f of FESTIVOS) await c.query('INSERT INTO festivo (fecha, nombre) VALUES ($1,$2)', [f.fecha, f.nombre]);
    await c.query('INSERT INTO mantenimiento (inicio, fin) VALUES ($1,$2)', [
      instanteSede(MANTENIMIENTO.fecha, MANTENIMIENTO.inicio),
      instanteSede(MANTENIMIENTO.fecha, MANTENIMIENTO.fin),
    ]);

    for (const p of PERSONAS) {
      const id = uuid7();
      await c.query(
        `INSERT INTO usuario (id, tipo_doc, documento_canonico, documento_original, nombres, apellidos, nacimiento, correo, correo_verificado,
           celular_e164, estado_celular, hash_clave, rol, mfa_secreto, mfa_activa, creado_en)
         VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          id,
          p.tipoDoc ?? null,
          p.documento ?? null,
          p.nombres,
          p.apellidos,
          p.nacimiento ?? null,
          p.correo,
          p.correoVerificado ?? true,
          p.celular ?? null,
          p.estadoCelular ?? 'verificado',
          await hash(p.clave_acceso, OPCIONES_ARGON),
          p.rol,
          p.mfa ?? null,
          !!p.mfa,
          ahora,
        ],
      );
      for (const s of p.sedes ?? []) await c.query('INSERT INTO asignacion_sede (usuario_id, sede_id) VALUES ($1,$2)', [id, sedeId[s]]);
      if (p.rol === 'paciente') {
        await c.query(`INSERT INTO consentimiento (id, usuario_id, tipo, version, otorgado_en, ip, canal) VALUES ($1,$2,'datos','2026-12',$3,'127.0.0.1','semilla')`, [uuid7(), id, ahora]);
      }
      if (p.medico) await crearMedico(c, p.medico, sedeId, espId, id);
    }
    for (const m of MEDICOS_SIN_CUENTA) await crearMedico(c, m, sedeId, espId, null);

    // EPS y convenios (HU-2.3): EPS Andina cubre Dermatología al 17,5 % en todas las sedes; Salud Total no cubre Dermatología
    for (const e of EPS_SEMILLA) {
      const epsId = uuid7();
      await c.query('INSERT INTO eps (id, nombre) VALUES ($1,$2)', [epsId, e.nombre]);
      for (const v of e.convenios) {
        await c.query(
          `INSERT INTO convenio_eps (id, eps_id, especialidad_id, sede_id, cubierta, tipo, valor, requiere_autorizacion, vigente_desde, creado_en)
           VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,'2026-01-01',$8)`,
          [uuid7(), epsId, espId[v.especialidad], v.cubierta, v.tipo, v.valor, v.autorizacion, ahora],
        );
      }
      for (const correo of e.afiliados) await c.query('UPDATE usuario SET eps_id = $1 WHERE correo = $2', [epsId, correo]);
    }

    // Procesos programados recurrentes (sección 9)
    const manana = sumarDias(fechaSede(ahora), 1);
    await c.query(`INSERT INTO trabajo (tipo, ejecutar_en, clave_unica) VALUES ('turnos.horizonte', $1, $2)`, [instanteSede(manana, '00:10:00'), `turnos.horizonte:${instanteSede(manana, '00:10:00').toISOString()}`]);
    await c.query(`INSERT INTO trabajo (tipo, ejecutar_en, clave_unica) VALUES ('auditoria.mantenimiento', $1, $2)`, [instanteSede(manana, '03:00:00'), `auditoria.mantenimiento:${instanteSede(manana, '03:00:00').toISOString()}`]);
    await c.query(`INSERT INTO trabajo (tipo, ejecutar_en, clave_unica) VALUES ('asistencia.reporte', $1, $2)`, [instanteSede(manana, '00:30:00'), `asistencia.reporte:${instanteSede(manana, '00:30:00').toISOString()}`]);
    await c.query("SELECT setval('cita_codigo_seq', 123, false) WHERE to_regclass('cita_codigo_seq') IS NOT NULL");
    // Conciliación diaria de las 02:00 (HU-5.5)
    await c.query(`INSERT INTO trabajo (tipo, ejecutar_en, clave_unica) VALUES ('conciliacion.diaria', $1, $2)`, [instanteSede(manana, '02:00:00'), `conciliacion.diaria:${instanteSede(manana, '02:00:00').toISOString()}`]);
    for (const f of semillasExtra) await f(c, { ahora, sedeId, espId });
    await c.query('COMMIT');
    return { reloj: ahora.toISOString() };
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

async function crearMedico(c: any, m: { nombre: string; combinaciones: { especialidad: string; sede: string }[] }, sedeId: Record<string, string>, espId: Record<string, string>, usuarioId: string | null) {
  const id = uuid7();
  await c.query('INSERT INTO medico (id, usuario_id, nombre) VALUES ($1,$2,$3)', [id, usuarioId, m.nombre]);
  for (const x of m.combinaciones) await c.query('INSERT INTO medico_especialidad_sede VALUES ($1,$2,$3)', [id, espId[x.especialidad], sedeId[x.sede]]);
}

/** Los incrementos siguientes registran aquí sus datos semilla (citas, convenios, autorizaciones...). */
export const semillasExtra: ((c: any, ctx: { ahora: Date; sedeId: Record<string, string>; espId: Record<string, string> }) => Promise<void>)[] = [];
