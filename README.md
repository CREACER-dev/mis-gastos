# Mis Gastos

Aplicación web para llevar las finanzas de una familia: ingresos, gastos, deudas y, como módulos opcionales, el trabajo en mensajería, un plan alimenticio y el control de dónde sale la plata de cada pago. Es multiusuario: cada persona tiene su cuenta y solo ve sus datos.

Corre en Cloudflare Workers con base de datos D1 (SQLite), dentro de la capa gratuita. El servidor es un API hecho con [Hono](https://hono.dev) y la interfaz es HTML, CSS y JavaScript sin framework.

Proyecto personal, desarrollado con asistencia de IA. Nació para reemplazar un libro de Excel.

## Qué hace

- **Resumen:** ingresos y gastos por mes, evolución histórica y pendientes.
- **Movimientos:** cada mes es una tarjeta con sus ingresos y sus gastos. Todo movimiento está en OK (pagado o recibido) o en PDT (pendiente) y cambia de estado con un clic, previa confirmación.
  - Repetir un movimiento en varios meses o copiar un mes completo a un rango de meses, viendo antes qué se va a crear.
  - Seleccionar varios para marcarlos, cambiarles el monto o el concepto, o eliminarlos. Eliminar se puede deshacer durante unos segundos.
  - Gastos parciales: cada gasto funciona como el presupuesto del mes y lleva su desglose (dispuesto, gastado y disponible).
- **Deudas:** registro y seguimiento.
- **Módulos opcionales**, que cada cuenta activa o desactiva:
  - *Mensajería:* calendario diario para quien trabaja en moto o carro (ingresos, gastos del vehículo y otros gastos), arqueo de dónde está la plata y meta diaria para cerrar el mes. Resalta los festivos de Colombia, que se calculan en el navegador (Ley 51 de 1983 y Ley 2382 de 2024).
  - *Plan alimenticio:* libreta de comidas con platos guardados y meta de calorías opcional.
  - *Plata por bolsillos:* cada ingreso recibido es un bolsillo y cada pago dice de cuál salió.

## Plata por bolsillos

Es la parte con más reglas. El servidor hace cumplir dos:

1. Ningún gasto pasa a OK sin decir de qué bolsillo salió la plata.
2. A ningún bolsillo se le carga más de lo que tiene.

Cada escritura valida primero, para poder explicar por qué algo no se puede, y va en un lote que termina con sentencias de comprobación: si una regla quedó rota, violan un `CHECK` a propósito y D1 deshace el lote completo. `GET /api/bolsillos/revision` lista lo que no cumpla las reglas; no debería devolver nada, y es lo que revisa la prueba `migracion/smoke_bolsillos.mjs` después de cada paso. Las reglas viven en `src/bolsillos.js`.

## Cuentas y seguridad

- Registro con clave de invitación; el primer usuario queda como administrador y dueño de la cuenta principal.
- Contraseñas con PBKDF2 y sal. Un administrador puede restablecer la de otra cuenta, bloquearla o eliminarla; la cuenta principal no se puede tocar desde la aplicación.
- Cookies de sesión `HttpOnly`, `Secure` y `SameSite=Lax`, firmadas con HMAC y ligadas al hash de la contraseña: cambiarla cierra las demás sesiones.
- Los secretos fallan cerrado: sin `SESSION_SECRET` no hay autenticación y sin `CLAVE_INVITACION` el registro queda cerrado.
- Freno de fuerza bruta en el inicio de sesión.
- SQL parametrizado, aislamiento por `usuario_id` en cada consulta, escape de todo lo que se pinta con `innerHTML`, comprobación de `Origin` en las peticiones que modifican datos y `Content-Security-Policy`.
- Validación en el servidor de montos y rangos de fecha.

## Estructura

| Ruta | Qué es |
|---|---|
| `src/index.js` | API: sesión, cuentas, movimientos, deudas, módulos y administración. |
| `src/bolsillos.js` | Reglas de «Plata por bolsillos». |
| `public/` | Interfaz web: `index.html`, `styles.css` y un archivo JavaScript por funcionalidad en `public/js/`. |
| `public/festivos.js` | Cálculo de los festivos de Colombia. |
| `schema.sql` | Esquema de la base de datos. |
| `migracion/` | Pruebas de humo con Playwright (`smoke_*.mjs` y el lanzador `pruebas.mjs`) y guiones de operación (`respaldar.mjs` y `recuperar_clave.mjs`). El nombre de la carpeta viene del origen del proyecto: la migración desde Excel. |

## Probar en local

Requiere Node.js.

```bash
npm install
npm run db:local     # crea las tablas en la base local
npm run dev          # http://127.0.0.1:8787
```

Antes de `npm run dev`, crea el archivo `.dev.vars` con los dos secretos:

```
SESSION_SECRET=un-texto-largo-y-aleatorio
CLAVE_INVITACION=clave-local-de-prueba
```

Al abrir la aplicación, regístrate con esa clave de invitación: el primer usuario queda como administrador.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run dev` | Levanta la aplicación en local. |
| `npm run lint` | Revisa el código con ESLint. |
| `npm test` | Levanta el servidor local, corre las pruebas de humo y lo cierra. |
| `npm run test:festivos` | Compara los festivos calculados con la API pública Nager.Date. |
| `npm run respaldo:local` y `npm run respaldo:nube` | Respaldan la base a un archivo con fecha y comprueban que tenga tablas y filas. |
| `npm run recuperar-clave` | Recupera la contraseña de la cuenta principal; exige acceso a la cuenta de Cloudflare. |
| `npm run deploy` | Publica en Cloudflare. |

Las pruebas usan Playwright con el navegador Edge instalado (`channel: 'msedge'`) y esperan que `CLAVE_INVITACION` sea `clave-local-de-prueba`. Tres de ellas entran a una cuenta existente y se omiten si no se pasan las variables `U` y `P`.

## Publicar en Cloudflare

1. `npx wrangler login`
2. `npx wrangler d1 create gastos-db`, y copiar en `wrangler.jsonc` el `database_id` que devuelve.
3. `npx wrangler d1 execute gastos-db --remote --file=schema.sql`
4. `npx wrangler secret put SESSION_SECRET` y `npx wrangler secret put CLAVE_INVITACION`
5. `npx wrangler deploy`
