'use client';
import { useSesion } from '@/lib/sesion';
import { Aviso } from '@/componentes/ui';

export default function Admin() {
  const { yo, denegado } = useSesion(['admin_sede', 'admin_general']);
  if (denegado) return <Aviso>No tienes permisos para ver esta página</Aviso>;
  return (
    <>
      <h1>Administración</h1>
      {yo && (
        <ul>
          <li>
            <a href="/admin/usuarios">Usuarios internos</a>
          </li>
          {yo.rol === 'admin_general' && (
            <>
              <li>
                <a href="/admin/parametros">Parámetros del sistema</a>
              </li>
              <li>
                <a href="/admin/mfa">Reinicio de verificación en dos pasos</a>
              </li>
            </>
          )}
          <li>
            <a href="/agenda/horario">Horarios de médicos</a>
          </li>
          <li>
            <a href="/admin/calendario">Tarifas, festivos y cierres</a>
          </li>
          <li>
            <a href="/admin/auditoria">Auditoría</a>
          </li>
          <li>
            <a href="/admin/suspensiones">Suspensiones por inasistencias</a>
          </li>
          {yo.rol === 'admin_general' && (
            <li>
              <a href="/admin/reembolsos">Reembolsos pendientes de gestión manual</a>
            </li>
          )}
        </ul>
      )}
    </>
  );
}
