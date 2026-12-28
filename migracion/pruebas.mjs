// Lanza todas las pruebas de humo locales de una sola vez.
//
// Antes había que acordarse del nombre de cada archivo y correrlas a mano una
// por una, así que en la práctica no se corrían nunca. Ahora: npm test
//
// Qué hace:
//   1. Levanta el servidor local (wrangler dev) y espera a que responda.
//   2. Corre cada prueba y guarda si pasó o falló.
//   3. Cierra el servidor (incluidos los procesos hijos, que en Windows
//      sobreviven si solo se mata al padre).
//   4. Imprime un resumen y devuelve código 1 si alguna falló.
//
// Las pruebas usan Playwright con el canal msedge (el Edge que ya está
// instalado), así no hace falta descargar los navegadores de Playwright.

import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as esperar } from 'node:timers/promises';

const PUERTO = 8787;
const URL_LOCAL = `http://127.0.0.1:${PUERTO}`;
const ESPERA_MAX_MS = 60000;

// `login: true` marca las pruebas que entran a una cuenta de verdad. Necesitan
// las variables U (usuario) y P (contraseña); sin ellas se omiten, en vez de
// fallar con un error confuso de Playwright.
const PRUEBAS = [
  ['smoke_dinero.mjs', 'Formato de dinero mientras se escribe', false],
  ['smoke_estado.mjs', 'Columna de estado (OK/PDT) en Movimientos', false],
  ['smoke_cambiar_estado.mjs', 'Cambiar OK/PDT con un clic, PDT al crear (su cuenta)', false],
  ['smoke_masivo.mjs', 'Repetir en varios meses y copiar un mes (su cuenta)', false],
  ['smoke_seleccion.mjs', 'Seleccionar varios: editar, eliminar, deshacer (su cuenta)', false],
  ['smoke_bolsillos.mjs', 'Plata por bolsillos: de dónde sale cada pago (sus cuentas)', false],
  ['smoke_tema.mjs', 'Cambio entre tema claro y oscuro', false],
  ['smoke_meta.mjs', 'Meta del mes en sus tres formas de trabajo', false],
  ['smoke_modulos.mjs', 'Activar y desactivar funcionalidades', false],
  ['smoke_comida.mjs', 'Módulo de comida contra la base (crea su cuenta)', false],
  ['smoke_comida_ui.mjs', 'Pestaña Comida en pantalla de teléfono', false],
  ['smoke_calidad.mjs', 'Vistas principales sin errores de JavaScript', true],
  ['smoke_mensajeria.mjs', 'Calendario de mensajería y arqueo', true],
  ['smoke_toasts.mjs', 'Avisos y diálogos de confirmación', true],
];

const hayCredenciales = Boolean(process.env.U && process.env.P);

const esWindows = process.platform === 'win32';

function matarArbol(proceso) {
  if (!proceso || proceso.killed) return;
  if (esWindows) {
    // En Windows, matar el proceso padre deja vivo a workerd ocupando el
    // puerto. taskkill /T se lleva también a los hijos.
    spawnSync('taskkill', ['/pid', String(proceso.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { process.kill(-proceso.pid, 'SIGTERM'); } catch { proceso.kill('SIGTERM'); }
  }
}

async function esperarServidor() {
  const limite = Date.now() + ESPERA_MAX_MS;
  while (Date.now() < limite) {
    try {
      const r = await fetch(URL_LOCAL, { signal: AbortSignal.timeout(2000) });
      if (r.status > 0) return true;
    } catch { /* todavía no levanta */ }
    await esperar(500);
  }
  return false;
}

console.log('\n  Levantando el servidor local...');
// El comando va como una sola cadena: pasar argumentos sueltos con shell:true
// está obsoleto en Node (no los escapa, solo los concatena).
const servidor = spawn(`npx wrangler dev --port ${PUERTO}`, {
  shell: true,
  stdio: 'ignore',
  detached: !esWindows,
});

let salida = 0;
try {
  if (!(await esperarServidor())) {
    console.error(`\n  El servidor no respondió en ${ESPERA_MAX_MS / 1000} segundos. ` +
      'Comprueba que el puerto ' + PUERTO + ' esté libre.\n');
    process.exitCode = 1;
  } else {
    console.log(`  Listo en ${URL_LOCAL}\n`);
    const resultados = [];
    for (const [archivo, descripcion, necesitaLogin] of PRUEBAS) {
      process.stdout.write(`  ${descripcion.padEnd(46)} `);
      if (necesitaLogin && !hayCredenciales) {
        console.log('OMITIDA');
        resultados.push({ archivo, descripcion, estado: 'omitida' });
        continue;
      }
      const r = spawnSync(process.execPath, [`migracion/${archivo}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const ok = r.status === 0;
      console.log(ok ? 'OK' : 'FALLA');
      if (!ok) {
        const detalle = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').slice(-6);
        for (const linea of detalle) console.log('      ' + linea);
      }
      resultados.push({ archivo, descripcion, estado: ok ? 'ok' : 'falla' });
    }

    const pasaron = resultados.filter((x) => x.estado === 'ok');
    const fallaron = resultados.filter((x) => x.estado === 'falla');
    const omitidas = resultados.filter((x) => x.estado === 'omitida');

    console.log('\n  ' + '-'.repeat(56));
    console.log(`  ${pasaron.length} pasaron · ${fallaron.length} fallaron · ${omitidas.length} omitidas`);
    if (fallaron.length) {
      console.log('  Fallaron: ' + fallaron.map((x) => x.archivo).join(', '));
      salida = 1;
    }
    if (omitidas.length) {
      console.log('\n  Las omitidas entran a una cuenta de verdad. Para correrlas,');
      console.log('  pasa tu usuario y contraseña como variables de entorno:');
      console.log('      Bash        U=tuusuario P=tuclave npm test');
      console.log('      PowerShell  $env:U="tuusuario"; $env:P="tuclave"; npm test');
    }
    console.log('');
  }
} finally {
  console.log('  Cerrando el servidor local...\n');
  matarArbol(servidor);
}

process.exit(salida);
