/** Incremento 2: búsqueda, retención, pago, conciliación, reembolsos, calendario, mis citas y comprobante. */
import { Module } from '@nestjs/common';
import { BusquedaController } from './busqueda';
import { RetencionesController } from './retenciones';
import { PagosController } from './pagos';
import { ReembolsosController } from './reembolsos';
import { CalendarioController } from './calendario';
import { CitasController } from './citas';

@Module({
  controllers: [BusquedaController, RetencionesController, PagosController, ReembolsosController, CalendarioController, CitasController],
})
export class ReservasModule {}
