/**
 * HU-1.4 Consentimiento y canales de notificación (RF-005, RF-017, S-90, S-94).
 * El correo transaccional es obligatorio; WhatsApp exige celular verificado y es único por número E.164.
 */
import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { formatoCelular, RESULTADO, T } from '@medireserva/mensajes';
import { pool, tx, uno } from '../infra/db';
import { reloj } from '../infra/reloj';
import { err } from '../infra/errores';
import { auditar } from '../infra/auditoria';
import { actor, sesion } from '../infra/sesion';
import { uuid7 } from '../infra/util';

interface Prefs {
  celular_e164: string | null;
  estado_celular: string;
  whatsapp_activo: boolean;
  nombres: string;
}

async function estado(usuarioId: string) {
  const u = (await uno<Prefs>(pool, 'SELECT celular_e164, estado_celular, whatsapp_activo, nombres FROM usuario WHERE id = $1', [usuarioId]))!;
  return {
    correo: true,
    correoEditable: false,
    correoNota: T.correoNecesario,
    whatsapp: u.whatsapp_activo,
    celular: u.celular_e164 ? formatoCelular(u.celular_e164) : null,
    celularVerificado: u.estado_celular === 'verificado',
  };
}

@Controller('preferencias')
export class PreferenciasController {
  @Get()
  async ver(@Req() req: Request) {
    const s = await sesion(req);
    return estado(s.usuarioId);
  }

  @Put()
  async cambiar(@Body() b: { correo?: boolean; whatsapp?: boolean }, @Req() req: Request) {
    const s = await sesion(req);
    if (b?.correo === false) throw err.dato(T.correoNecesario, 'CORREO_OBLIGATORIO');
    if (typeof b?.whatsapp !== 'boolean') return estado(s.usuarioId);
    const u = (await uno<Prefs>(pool, 'SELECT celular_e164, estado_celular, whatsapp_activo, nombres FROM usuario WHERE id = $1', [s.usuarioId]))!;
    const ahora = reloj.now();
    if (b.whatsapp && !u.whatsapp_activo) {
      if (u.estado_celular !== 'verificado') throw err.dato(T.verificaCelularWhatsapp, 'CELULAR_NO_VERIFICADO', { siguiente: '/verificar-celular' });
      const otro = await uno(pool, 'SELECT 1 FROM usuario WHERE celular_e164 = $1 AND whatsapp_activo AND id <> $2', [u.celular_e164, s.usuarioId]);
      if (otro) throw err.conflicto(T.numeroEnOtraCuenta, 'NUMERO_EN_OTRA_CUENTA');
      try {
        await tx(async (c) => {
          await c.query('UPDATE usuario SET whatsapp_activo = true WHERE id = $1', [s.usuarioId]);
          await c.query(`INSERT INTO consentimiento (id, usuario_id, tipo, version, otorgado_en, ip, canal) VALUES ($1,$2,'whatsapp',NULL,$3,$4,'whatsapp')`, [
            uuid7(),
            s.usuarioId,
            ahora,
            s.ip,
          ]);
          await auditar(actor(s), { accion: 'Activación de WhatsApp', entidad: 'usuario', entidadId: s.usuarioId, despues: { whatsapp: true }, resultado: RESULTADO.exito }, c);
        });
      } catch (e) {
        // Carrera de dos cuentas por el mismo número: el índice único parcial decide (S-90)
        if ((e as { code?: string }).code === '23505') throw err.conflicto(T.numeroEnOtraCuenta, 'NUMERO_EN_OTRA_CUENTA');
        throw e;
      }
    } else if (!b.whatsapp && u.whatsapp_activo) {
      await tx(async (c) => {
        await c.query('UPDATE usuario SET whatsapp_activo = false WHERE id = $1', [s.usuarioId]);
        await c.query(`UPDATE consentimiento SET revocado_en = $2 WHERE usuario_id = $1 AND tipo = 'whatsapp' AND revocado_en IS NULL`, [s.usuarioId, ahora]);
        await auditar(actor(s), { accion: 'Revocación de WhatsApp', entidad: 'usuario', entidadId: s.usuarioId, despues: { whatsapp: false }, resultado: RESULTADO.exito }, c);
      });
    }
    return estado(s.usuarioId);
  }
}
