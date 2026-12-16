'use client';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { api } from '@/lib/api';

export function Encabezado() {
  const ruta = usePathname();
  const [rol, setRol] = useState<string | null>(null);
  useEffect(() => {
    api.get('/yo').then((r) => setRol(r.ok ? r.body.rol : null));
  }, [ruta]);
  const salir = async () => {
    await api.del('/sesion');
    window.location.assign('/login');
  };
  return (
    <header className="encabezado">
      <a className="marca" href="/">
        MediReserva
      </a>
      <nav aria-label="Principal">
        {(!rol || rol === 'paciente') && <a href="/buscar">Buscar cita</a>}
        {rol === 'paciente' && (
          <>
            <a href="/mis-citas">Mis citas</a>
            <a href="/cuenta">Mi cuenta</a>
          </>
        )}
        {rol && rol !== 'paciente' && <a href="/agenda">Agenda del día</a>}
        {rol && rol !== 'paciente' && <a href="/agenda/bloqueos">Bloqueos</a>}
        {rol === 'medico' && <a href="/agenda/horario">Mi horario</a>}
        {(rol === 'admin_general' || rol === 'admin_sede') && <a href="/admin">Administración</a>}
        {rol ? (
          <button type="button" onClick={salir}>
            Cerrar sesión
          </button>
        ) : (
          <>
            <a href="/login">Iniciar sesión</a>
            <a href="/registro">Crear cuenta</a>
          </>
        )}
      </nav>
    </header>
  );
}
