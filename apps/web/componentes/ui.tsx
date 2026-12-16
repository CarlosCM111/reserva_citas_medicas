'use client';
import type { ReactNode } from 'react';

export function Aviso({ tipo = 'error', children }: { tipo?: 'error' | 'ok' | 'info'; children: ReactNode }) {
  if (!children) return null;
  return (
    <div role={tipo === 'error' ? 'alert' : 'status'} className={`aviso aviso-${tipo}`}>
      {children}
    </div>
  );
}

export function Campo(props: {
  id: string;
  etiqueta: string;
  valor: string;
  onCambio: (v: string) => void;
  tipo?: string;
  error?: string;
  autoComplete?: string;
  ayuda?: string;
  inputMode?: 'numeric' | 'tel' | 'email' | 'text';
}) {
  const desc = [props.error ? `${props.id}-error` : '', props.ayuda ? `${props.id}-ayuda` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="campo">
      <label htmlFor={props.id}>{props.etiqueta}</label>
      <input
        id={props.id}
        name={props.id}
        type={props.tipo ?? 'text'}
        value={props.valor}
        onChange={(e) => props.onCambio(e.target.value)}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={desc}
        autoComplete={props.autoComplete}
        inputMode={props.inputMode}
      />
      {props.ayuda && (
        <p id={`${props.id}-ayuda`} className="ayuda">
          {props.ayuda}
        </p>
      )}
      {props.error && (
        <p id={`${props.id}-error`} className="error-campo">
          {props.error}
        </p>
      )}
    </div>
  );
}

/** CAPTCHA simulado del entorno de QA y local (S-102). En producción se reemplaza por el proveedor real detrás del mismo puerto. */
export function Captcha({ resuelto, onResolver }: { resuelto: boolean; onResolver: (token: string | null) => void }) {
  return (
    <fieldset className="captcha">
      <legend>Verificación de seguridad</legend>
      <label>
        <input type="checkbox" checked={resuelto} onChange={(e) => onResolver(e.target.checked ? 'captcha-valido' : null)} /> No soy un robot
      </label>
    </fieldset>
  );
}
