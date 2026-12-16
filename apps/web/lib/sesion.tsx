'use client';
import { useEffect, useState } from 'react';
import { api, irALogin } from './api';

export interface Yo {
  id: string;
  rol: 'paciente' | 'medico' | 'recepcionista' | 'admin_sede' | 'admin_general';
  mfaOk: boolean;
  sedes: string[];
  medicoId: string | null;
  nombres: string;
  apellidos: string;
  correo: string;
  celular: string | null;
  estadoCelular: string;
  estadoCuenta: string;
  whatsapp: boolean;
  mfaActiva: boolean;
}

/** Exige sesión: si la API responde 401 (inactividad PAR-23, revocada o sin MFA) vuelve al login. */
export function useSesion(roles?: Yo['rol'][]) {
  const [yo, setYo] = useState<Yo | null>(null);
  const [denegado, setDenegado] = useState(false);
  useEffect(() => {
    api.get<Yo>('/yo').then((r) => {
      if (r.status === 401) return irALogin();
      if (!r.ok) return setDenegado(true);
      if (roles && !roles.includes(r.body.rol)) return setDenegado(true);
      if (r.body.rol !== 'paciente' && !r.body.mfaOk) return window.location.assign('/mfa/configurar');
      setYo(r.body);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { yo, denegado };
}
