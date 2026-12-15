import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { T, msg } from '@medireserva/mensajes';
import { auditoria, catalogo, cerrarBd, idUsuario, post, put, reiniciar, sesion, sql } from '../../soporte/cliente';

describe('HU-1.5 Usuarios internos, roles y MFA @inc1', () => {
  beforeEach(reiniciar);
  afterAll(cerrarBd);

  it('TC-1.5-02 Impedir al Administrador de sede asignar una sede ajena @P1', async () => {
    const c = await catalogo();
    const adm = await sesion('adm.norte@clinica.com');
    const rec = await idUsuario('rec.norte@clinica.com');
    const r = await put(`/admin/usuarios/${rec}`, { sedes: [c.sede('Sede Norte'), c.sede('Sede Sur')] }, { token: adm });
    expect(r.status).toBe(403);
    expect(r.body.mensaje).toBe(T.sinPermisosSede('Sede Sur'));
    expect(await sql(`SELECT sede_id FROM asignacion_sede WHERE usuario_id = $1`, [rec])).toEqual([{ sede_id: c.sede('Sede Norte') }]);
    expect(await auditoria(`accion = 'Edición de usuario interno' AND resultado = 'Denegado'`)).toHaveLength(1);
  });

  it('TC-1.5-03 Impedir al Administrador de sede crear administradores @P1', async () => {
    const c = await catalogo();
    const adm = await sesion('adm.norte@clinica.com');
    const r = await post('/admin/usuarios', { correo: 'adm2.norte@clinica.com', nombres: 'Otro', apellidos: 'Admin', rol: 'admin_sede', sedes: [c.sede('Sede Norte')] }, { token: adm });
    expect(r.status).toBe(403);
    expect(r.body.mensaje).toBe(msg('MSG-06'));
    expect(await sql(`SELECT 1 FROM usuario WHERE correo = 'adm2.norte@clinica.com'`)).toHaveLength(0);
    expect(await auditoria(`accion = 'Alta de usuario interno' AND resultado = 'Denegado'`)).toHaveLength(1);
  });

  it('TC-1.5-05 Impedir a un médico editar la agenda de otro médico @P1', async () => {
    const c = await catalogo();
    const nunez = await sesion('dr.nunez@clinica.com');
    const ortiz = c.medico('Ortiz');
    const r = await put(
      `/agenda/${ortiz}/plantilla`,
      { sedeId: c.sede('Sede Norte'), especialidadId: c.esp('Dermatología'), duracion: 20, franjas: [{ diaSemana: 1, inicio: '08:00', fin: '12:00' }] },
      { token: nunez },
    );
    expect(r.status).toBe(403);
    expect(await sql(`SELECT 1 FROM plantilla_horario WHERE medico_id = $1`, [ortiz])).toHaveLength(0);
    expect((await auditoria(`resultado = 'Denegado' AND entidad_id = $1`, [ortiz])).length).toBeGreaterThan(0);
  });

  it('TC-1.5-11 Impedir dejar menos de 2 Administradores generales @P1', async () => {
    const laura = await sesion('laura@clinica.com');
    const pedro = await idUsuario('pedro@clinica.com');
    const a = await put(`/admin/usuarios/${pedro}`, { activo: false }, { token: laura });
    expect(a.status).toBe(409);
    expect(a.body.mensaje).toBe(T.minimoAdmins);
    const b = await put(`/admin/usuarios/${pedro}`, { rol: 'admin_sede' }, { token: laura });
    expect(b.status).toBe(409);
    expect(b.body.mensaje).toBe(T.minimoAdmins);
    const nuevo = await post('/admin/usuarios', { correo: 'tercero@clinica.com', nombres: 'Tercero', apellidos: 'Admin', rol: 'admin_general' }, { token: laura });
    expect(nuevo.status).toBe(201);
    const c = await put(`/admin/usuarios/${pedro}`, { activo: false }, { token: laura });
    expect(c.status).toBe(200);
  });
});
