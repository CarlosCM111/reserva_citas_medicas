'use client';
import { useSesion } from '@/lib/sesion';

export default function MisCitas() {
  const { yo } = useSesion(['paciente']);
  if (!yo) return <h1>Mis citas</h1>;
  return (
    <>
      <h1>Mis citas</h1>
      <p>Hola {yo.nombres.split(' ')[0]}</p>
      <section aria-labelledby="proximas">
        <h2 id="proximas">Próximas</h2>
        <p>No tienes citas próximas.</p>
      </section>
      <section aria-labelledby="historial">
        <h2 id="historial">Historial</h2>
        <p>Sin citas anteriores.</p>
      </section>
    </>
  );
}
