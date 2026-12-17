# MediReserva

Sistema de reserva de citas médicas (monorepo). La especificación está en `Proyecto/` (historias de usuario V6, requerimientos, plan de implementación y casos de prueba).

| Carpeta | Contenido |
|---|---|
| `apps/api` | API (NestJS): identidad, catálogo, agenda, búsqueda, retenciones, pagos, citas, auditoría |
| `apps/worker` | Procesos programados y outbox (recordatorios, horizonte de turnos, conciliación…) |
| `apps/web` | Frontend (Next.js) |
| `apps/simuladores` | Pasarela con 3-D Secure, EPS, SMS/voz, WhatsApp, CAPTCHA y contraseñas comprometidas |
| `packages/dominio`, `packages/mensajes` | Reglas de dominio y textos de pantalla compartidos |
| `tests/api`, `tests/e2e` | Pruebas de API (Vitest) y de interfaz (Playwright) |
| `docker/` | Entornos de Docker Compose |

Requisito: Docker Desktop. Todos los comandos se ejecutan desde la raíz del repositorio.

## Dos entornos

Hay dos entornos independientes que pueden correr a la vez. Usan las mismas imágenes y el mismo código; cambian los datos, el reloj y los puertos.

| | Uso manual | Pruebas automáticas |
|---|---|---|
| Archivo | `docker/compose.manual.yaml` | `docker/compose.yaml` (+ `compose.pruebas.yaml`) |
| Web | http://localhost:3000 | http://localhost:3100 |
| Correos (Mailpit) | http://localhost:8025 | http://localhost:8026 |
| Simuladores | http://localhost:4100 | http://localhost:4101 |
| Datos | Persistentes en volúmenes; los datos demo se cargan solo la primera vez | Se reinician en cada prueba (semilla de la sección 14.3) |
| Reloj | Hora real de Bogotá, avanzando | Congelado en martes 15/12/2026 10:00, controlable por `/qa/reloj` |

### Uso manual

```
docker compose -f docker/compose.manual.yaml up -d --build --wait   # levantar (npm run manual:up)
docker compose -f docker/compose.manual.yaml down                   # detener, conserva los datos (npm run manual:down)
docker compose -f docker/compose.manual.yaml down -v                # borrar los datos y empezar de cero
```

Al levantarse por primera vez, el servicio `demo-inicial` carga la semilla 14.3 y además:

- médicos y tarifas en Sede Centro (en la semilla de pruebas esa sede no tiene agenda);
- horarios publicados para cada combinación médico-especialidad-sede (lunes a viernes 08:00–12:00 o 14:00–18:00, o sábado 08:00–12:00; turnos de 20 min) hasta el horizonte de 60 días;
- el reloj en la hora real. El worker publica cada noche el día nuevo del horizonte.

### Pruebas automáticas

```
docker compose -f docker/compose.yaml up -d --build --wait                                        # npm run up
docker compose -f docker/compose.yaml -f docker/compose.pruebas.yaml build pruebas-api
docker compose -f docker/compose.yaml -f docker/compose.pruebas.yaml run --rm pruebas-api         # API (npm run test:api)
docker compose -f docker/compose.yaml -f docker/compose.pruebas.yaml run --rm playwright --project=chromium   # UI (npm run test:e2e)
```

- La imagen `pruebas-api` copia los specs: reconstrúyela antes de correrla.
- No corras Vitest y Playwright a la vez (ambos reinician la base) ni reconstruyas `api`/`web` durante una corrida de Playwright.
- Tras cambiar textos de pantallas, reconstruye `web` antes de Playwright.
- `docker compose -f docker/compose.yaml run --rm demo` carga los datos demo también en este entorno (los borra la siguiente prueba).
- Para los 5 navegadores: `--project=chromium`, `firefox`, `webkit`, `movil-360` y `movil-ios`, uno a la vez.

**Cobertura (V7, 16/12/2026):** 420 de los 421 casos de `Proyecto/03_fase3_priorizacion_casos_V7.csv` tienen prueba automatizada (320 solo de API, 68 solo de Playwright y 32 en ambas). Última regresión completa (16/12/2026, ya con los estilos nuevos): API 352 de 352 y Playwright 98 de 98 en cada uno de los 5 navegadores, sin reintentos. Cada prueba lleva el ID del caso (`TC-x.y-nn`) en el nombre o en sus etiquetas; las columnas `Automatizado` y `Pruebas automatizadas` del CSV dicen dónde está cada una. Queda fuera TC-4.1-19 (p95 con agenda completa y 50 usuarios), que solo vale medido con k6 en un staging con volumen de producción. Para cruzar el CSV con las pruebas:

```
docker run --rm -v "$PWD:/p" -w /p/Proyecto python:3.13-slim python verificar_trazabilidad_requerimientos_V7.py /p/Proyecto
```

No se automatizan aquí (requieren infraestructura o personas fuera de este entorno): la prueba de penetración externa, la carga de 1.500 usuarios en AWS, la revisión con lector de pantalla y en dispositivos reales, y la integración con la pasarela y las EPS reales.

**Puntos de fallo de QA:** `POST /qa/fallo {"punto": "correo", "activo": true}` simula el servidor de correo caído (503) durante 10 min; `{"punto": "reprogramacion"}` falla el intercambio de una reprogramación. Solo existen con `MODO=qa`.

## Datos de prueba

Usuarios y contraseñas: `apps/api/src/qa/datos-semilla.ts` (valores de prueba, sin secretos reales).

| Usuario | Rol | Notas |
|---|---|---|
| ana@correo.com | Paciente | EPS Andina: cubre Dermatología (17,5 %) y Pediatría (copago fijo 4.500 COP); no cubre Medicina general |
| luis@correo.com | Paciente | Salud Total: cubre Medicina general (10 %); no cubre Dermatología |
| marta@correo.com, rosa@correo.com | Pacientes | |
| dr.nunez@clinica.com, dra.ortiz@clinica.com | Médicos | Núñez: Dermatología (Norte y Sur) y Medicina general (Norte) |
| laura@clinica.com, pedro@clinica.com | Administrador general | Con MFA |
| adm.norte@clinica.com | Administrador de sede | Sede Norte, con MFA |
| rec.norte@clinica.com | Recepcionista | Sede Norte, con MFA |

Tarjetas del simulador de la pasarela:

| Número | Resultado |
|---|---|
| 4111 1111 1111 1111 | Aprobada |
| 4000 0000 0000 9995 | Rechazada por fondos insuficientes (el turno sigue retenido mientras dure la cuenta regresiva) |
| 4000 0000 0000 3220 | Pide 3-D Secure (pantalla del banco con Aprobar / Rechazar / Cancelar) |

Mensajes simulados: `http://localhost:4100/control/sms/mensajes` y `/control/whatsapp/mensajes` (en el entorno de pruebas, puerto 4101).

## Comportamientos que conviene conocer

- **Inicio y menú (16/12/2026):** la búsqueda sigue siendo pública (HU-4.1). Su único acceso es "Buscar cita" en el menú; el inicio ya no repite el enlace y muestra "Iniciar sesión" y "Crear cuenta" a quien no tiene sesión. Los estilos están en `apps/web/app/globals.css` (contraste AA y objetivos táctiles de 44 px; la revisión con axe de las pruebas de pantalla los verifica).

- **Búsqueda (HU-4.1, S-04):** solo la especialidad es obligatoria. Sin fecha inicial se busca desde hoy; sin fecha final se completan PAR-02 días (7). Máximo 31 días por búsqueda y nunca más allá del horizonte de 60 días. La pantalla muestra el rango aplicado, por ejemplo "Turnos del 17/12/2026 al 23/12/2026 (sin fecha final se muestran 7 días)". Solo se ofrecen turnos que empiezan al menos 1 h después de la hora actual.
- **Turno tomado a la vez:** quien retiene primero se queda con el turno; el segundo ve "Este turno acaba de ser tomado" con los turnos más cercanos. Una búsqueda nueva borra ese aviso.
- **Plazo de cancelación (S-14, PAR-10, PAR-11):** con PAR-10 = 24 h, una cita reservada con menos de 24 h de antelación muestra "Sin cancelación gratuita: el plazo terminó el … Si cancelas, no hay reembolso" (o el porcentaje que se devuelve si PAR-11 < 100). Con más antelación se muestra "Cancelación gratuita hasta el …".
- **Confirmación:** el comprobante (PDF) llega siempre por correo, y por WhatsApp si el paciente lo activó en "Mi cuenta" con el celular verificado. Al confirmar o reprogramar, la pantalla dice "Te enviamos el detalle de la cita a a***@correo.com" (correo enmascarado). Si `BANDEJA_CORREO_URL` está configurada, añade el enlace "Abrir mi correo" (en local apunta a Mailpit; en producción, sin valor, no hay enlace).

## Pendiente

OpenTelemetry, Terraform, CI, k6/ZAP y adaptadores reales de pasarela y EPS (hoy solo simuladores). Ver `Proyecto/preparacion_salida_T-5.4.md`.
