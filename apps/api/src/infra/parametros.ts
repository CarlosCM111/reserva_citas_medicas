/** Lectura de los parámetros vigentes (versión más alta de parametro_conjunto). */
import { Parametros, parametrosPorDefecto } from '@medireserva/dominio';
import { Db, uno } from './db';

export async function parametrosVigentes(db: Db): Promise<{ version: number; valores: Parametros; creadoEn?: Date }> {
  const r = await uno<{ version: number; valores: Parametros; creado_en: Date }>(
    db,
    'SELECT version, valores, creado_en FROM parametro_conjunto ORDER BY version DESC LIMIT 1',
  );
  if (!r) return { version: 0, valores: parametrosPorDefecto() };
  return { version: r.version, valores: { ...parametrosPorDefecto(), ...r.valores }, creadoEn: r.creado_en };
}

export async function par(db: Db, clave: string): Promise<number> {
  return (await parametrosVigentes(db)).valores[clave] as number;
}
