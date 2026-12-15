import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T, msg } from '@medireserva/mensajes';
import { cerrarBd, correosPara, fijarReloj, ipNueva, mensajesCanal, p95, post, registroValido, reiniciar, sql, tokenDe } from '../../soporte/cliente';

const registrar = (extra: Record<string, unknown>, ip = ipNueva()) => post('/registro', registroValido(extra), { ip });

describe('HU-1.1 Registro de paciente @inc1', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-1.1-05 Rechazar contraseña sin número y contraseña comprometida @P1', async () => {
    const a = await registrar({ correo: 'n1@correo.com', documento: '52000001', clave: 'Abcdefghij' });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe(T.claveLetraNumero);
    const b = await registrar({ correo: 'n2@correo.com', documento: '52000002', clave: 'Password1234' });
    expect(b.status).toBe(400);
    expect(b.body.mensaje).toBe(T.claveComprometida);
    expect(await sql(`SELECT 1 FROM usuario WHERE correo IN ('n1@correo.com','n2@correo.com')`)).toHaveLength(0);
  });

  it('TC-1.1-06 Validar la mayoría de edad en el borde del día 18 @P1', async () => {
    const a = await registrar({ correo: 'menor@correo.com', documento: '52000003', nacimiento: '2008-12-16' });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe(T.menorEdad);
    const b = await registrar({ correo: 'cumple18@correo.com', documento: '52000004', nacimiento: '2008-12-15' });
    expect(b.status).toBe(200);
    expect(b.body.mensaje).toBe(T.revisaCorreo);
  });

  it('TC-1.1-07 Calcular la edad de un nacido el 29/02 en año no bisiesto @P1 @reloj', async () => {
    await fijarReloj('2026-02-28T10:00:00');
    const a = await registrar({ correo: 'bisiesto@correo.com', documento: '52000005', nacimiento: '2008-02-29' });
    expect(a.status).toBe(400);
    expect(a.body.mensaje).toBe(T.menorEdad);
    await fijarReloj('2026-03-01T10:00:00');
    const b = await registrar({ correo: 'bisiesto@correo.com', documento: '52000005', nacimiento: '2008-02-29' });
    expect(b.status).toBe(200);
    expect(await sql(`SELECT 1 FROM usuario WHERE correo = 'bisiesto@correo.com'`)).toHaveLength(1);
  });

  it('TC-1.1-11 Rechazar el tipo de documento TI @P1', async () => {
    const r = await registrar({ tipoDocumento: 'TI', documento: '1098765432', correo: 'ti@correo.com' });
    expect(r.status).toBe(400);
    expect(r.body.mensaje).toBe(msg('MSG-01'));
  });

  it('TC-1.1-12 Responder igual ante un documento ya registrado y avisar a la titular @P1', async () => {
    const dup: number[] = [];
    const ctl: number[] = [];
    const codigos = new Set<number>();
    for (let i = 0; i < 20; i++) {
      const d = await registrar({ documento: '1020304050', correo: `otro${i}@correo.com` });
      const c = await registrar({ documento: String(52998877 + i * 7), correo: `nuevo${i}@correo.com` });
      for (const r of [d, c]) {
        codigos.add(r.status);
        expect(r.body.mensaje).toBe(T.revisaCorreo);
      }
      dup.push(d.body.tiempoServidorMs);
      ctl.push(c.body.tiempoServidorMs);
    }
    expect([...codigos]).toEqual([200]);
    expect(Math.abs(p95(dup) - p95(ctl))).toBeLessThanOrEqual(100);
    expect(await sql(`SELECT 1 FROM usuario WHERE documento_canonico = '1020304050'`)).toHaveLength(1);
    const aviso = await correosPara('ana@correo.com');
    expect(aviso.some((m) => m.Subject === T.asuntoIntentoRegistro)).toBe(true);
    const [otro] = await correosPara('otro0@correo.com');
    expect(otro.Subject).toBe(T.asuntoContinuaRegistro);
    const v = await post('/verificar-correo', { token: tokenDe(otro.Text, '/verificar-correo?token') });
    expect(v.body.mensaje).toBe(T.registroNoCompletado);
    expect(await mensajesCanal('sms')).toHaveLength(0);
  });

  it('TC-1.1-13 Responder igual ante un correo ya registrado @P1', async () => {
    const r = await registrar({ documento: '79111222', correo: 'ana@correo.com' });
    expect(r.status).toBe(200);
    expect(r.body.mensaje).toBe(T.revisaCorreo);
    expect(await sql(`SELECT 1 FROM usuario WHERE documento_canonico = '79111222'`)).toHaveLength(0);
    const aviso = (await correosPara('ana@correo.com')).find((m) => m.Subject === T.asuntoIntentoRegistro);
    expect(aviso?.Text).toContain('/login');
    expect(aviso?.Text).toContain('/recuperar');
  });

  it('TC-1.1-14 Detectar pasaporte duplicado escrito con guiones, puntos o minúsculas @P1', async () => {
    expect((await registrar({ tipoDocumento: 'PA', documento: 'AB-123.456', correo: 'pa0@correo.com' })).status).toBe(200);
    for (const [doc, correo] of [['AB123456', 'pa1@correo.com'], ['ab 123456', 'pa2@correo.com']]) {
      const r = await registrar({ tipoDocumento: 'PA', documento: doc, correo });
      expect(r.body.mensaje).toBe(T.revisaCorreo);
    }
    const filas = await sql(`SELECT documento_canonico FROM usuario WHERE tipo_doc = 'PA'`);
    expect(filas).toEqual([{ documento_canonico: 'AB123456' }]);
  });

  it('TC-1.1-15 Detectar CE duplicada con cero a la izquierda y guion @P1', async () => {
    expect((await registrar({ tipoDocumento: 'CE', documento: 'E-0012345', correo: 'ce1@correo.com' })).status).toBe(200);
    const r = await registrar({ tipoDocumento: 'CE', documento: 'E0012345', correo: 'ce2@correo.com' });
    expect(r.body.mensaje).toBe(T.revisaCorreo);
    expect(await sql(`SELECT documento_canonico FROM usuario WHERE tipo_doc = 'CE'`)).toEqual([{ documento_canonico: 'E0012345' }]);
  });

  it('TC-1.1-16 Crear una sola cuenta con dos registros concurrentes del mismo documento canónico @P1', async () => {
    const [a, b] = await Promise.all([
      registrar({ tipoDocumento: 'PA', documento: 'AB-123.456', correo: 'h1@correo.com' }),
      registrar({ tipoDocumento: 'PA', documento: 'AB123456', correo: 'h2@correo.com' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.mensaje, b.body.mensaje]).toEqual([T.revisaCorreo, T.revisaCorreo]);
    expect(await sql(`SELECT 1 FROM usuario WHERE documento_canonico = 'AB123456'`)).toHaveLength(1);
  });

  it('TC-1.1-17 Limitar a 10 registros por minuto por IP @P1', async () => {
    const ip = '181.50.3.7';
    for (let i = 1; i <= 10; i++) {
      const r = await registrar({ documento: String(70000000 + i), correo: `rl${String(i).padStart(2, '0')}@correo.com` }, ip);
      expect(r.status).toBe(200);
    }
    const r = await registrar({ documento: '70000011', correo: 'rl11@correo.com' }, ip);
    expect(r.status).toBe(429);
    expect(r.body.mensaje).toBe(T.demasiadosIntentos);
  });

  it('TC-1.1-18 Limitar a 3 registros por correo al día sin revelar el límite @P1', async () => {
    for (let i = 0; i < 3; i++) await registrar({ documento: String(80123120 + i), correo: 'otro@correo.com' });
    const antes = (await correosPara('otro@correo.com')).length;
    const r = await registrar({ documento: '80123123', correo: 'otro@correo.com' });
    expect(r.status).toBe(200);
    expect(r.body.mensaje).toBe(T.revisaCorreo);
    expect((await correosPara('otro@correo.com')).length).toBe(antes);
    expect(await sql(`SELECT 1 FROM monitoreo WHERE tipo = 'registro_limite_correo'`)).toHaveLength(1);
  });

  it('TC-1.1-19 Aplicar el límite ampliado a la IP registrada de una sede @P1', async () => {
    for (let i = 1; i <= 11; i++) {
      const r = await registrar({ documento: String(71000000 + i), correo: `kiosco${String(i).padStart(2, '0')}@correo.com` }, '190.25.10.4');
      expect(r.status, `registro ${i}`).toBe(200);
    }
    expect(await sql(`SELECT 1 FROM usuario WHERE correo LIKE 'kiosco%'`)).toHaveLength(11);
  });
});
