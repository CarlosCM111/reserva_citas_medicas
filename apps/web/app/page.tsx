'use client';
/**
 * Inicio. La búsqueda sigue siendo pública (HU-4.1); su único acceso es "Buscar cita" en el menú.
 * Sin sesión se ofrecen "Iniciar sesión" y "Crear cuenta"; con sesión, solo la bienvenida.
 */
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

export default function Inicio() {
  const [rol, setRol] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    api.get('/yo').then((r) => setRol(r.ok ? r.body.rol : null));
  }, []);

  return (
    <section className="portada">
      <h1>Reserva tu cita médica</h1>
      <p className="destacado">Busca turnos por especialidad, sede y fecha, reserva y paga en línea. Usa &quot;Buscar cita&quot; en el menú para empezar.</p>
      <ul className="ventajas">
        <li>Turnos de todas las sedes en un solo lugar</li>
        <li>Pago en línea o con tu EPS</li>
        <li>Confirmación y recordatorios por correo y WhatsApp</li>
      </ul>
      {rol === null && (
        <div className="acciones">
          <a className="boton" href="/login">
            Iniciar sesión
          </a>
          <a className="boton secundario" href="/registro">
            Crear cuenta
          </a>
        </div>
      )}
    </section>
  );
}
