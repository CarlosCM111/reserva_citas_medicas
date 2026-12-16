import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Encabezado } from '@/componentes/encabezado';

export const metadata: Metadata = { title: 'MediReserva', description: 'Reserva de citas médicas' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-CO">
      <body>
        <Encabezado />
        <main id="contenido">{children}</main>
      </body>
    </html>
  );
}
