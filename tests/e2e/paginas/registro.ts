import type { Page } from '@playwright/test';

export interface DatosRegistro {
  tipo?: 'CC' | 'CE' | 'PA';
  documento: string;
  nombres: string;
  apellidos: string;
  nacimiento: string; // AAAA-MM-DD
  correo: string;
  celular: string;
  clave: string;
  acepta?: boolean;
}

export const ANA: DatosRegistro = {
  tipo: 'CC',
  documento: '1020304050',
  nombres: 'Ana',
  apellidos: 'Pérez',
  nacimiento: '1990-05-10',
  correo: 'ana@correo.com',
  celular: '+57 300 123 4567',
  clave: 'Medi2026Seg',
};

export class PaginaRegistro {
  constructor(private page: Page) {}
  async abrir() {
    await this.page.goto('/registro');
  }
  async llenar(d: DatosRegistro) {
    const p = this.page;
    await p.getByLabel('Tipo de documento').selectOption(d.tipo ?? 'CC');
    await p.getByLabel('Número de documento').fill(d.documento);
    await p.getByLabel('Nombres').fill(d.nombres);
    await p.getByLabel('Apellidos').fill(d.apellidos);
    await p.getByLabel('Fecha de nacimiento').fill(d.nacimiento);
    await p.getByLabel('Correo electrónico').fill(d.correo);
    await p.getByLabel('Celular').fill(d.celular);
    await p.getByLabel('Contraseña').fill(d.clave);
    const politica = p.getByRole('checkbox', { name: /política de tratamiento de datos/ });
    if (d.acepta !== false) await politica.check();
    else await politica.uncheck();
  }
  boton() {
    return this.page.getByRole('button', { name: 'Crear cuenta' });
  }
  async crear(d: DatosRegistro) {
    await this.abrir();
    await this.llenar(d);
    await this.boton().click();
  }
}
