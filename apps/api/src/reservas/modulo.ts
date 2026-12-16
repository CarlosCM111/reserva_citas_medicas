/** Incrementos 2 y 3: búsqueda, retención, pago, conciliación, reembolsos, calendario, mis citas y comprobante. */
import { Module } from '@nestjs/common';
import { BusquedaController } from './busqueda';
import { RetencionesController } from './retenciones';
import { PagosController } from './pagos';
import { ReembolsosController } from './reembolsos';
import { AfectadasController } from './afectadas';
import { CalendarioController } from './calendario';
import { CitasController } from './citas';
import { EpsController } from './eps';
import { CambiosController } from './cambios';
import { NotificacionesController } from './notificaciones';
import { AtencionController } from './atencion';
import { InasistenciasController } from './inasistencias';

@Module({
  controllers: [BusquedaController, RetencionesController, PagosController, ReembolsosController, CalendarioController, CitasController, EpsController, CambiosController, NotificacionesController, AfectadasController, AtencionController, InasistenciasController],
})
export class ReservasModule {}
