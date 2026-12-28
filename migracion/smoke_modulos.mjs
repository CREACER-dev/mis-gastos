// Comprueba el sistema de funcionalidades opcionales (módulos) sin iniciar sesión.
//
// Cubre lo que el refactor a data-modulo puede romper, que es justo lo que las
// pruebas con login no alcanzan a revisar:
//   1. Con el módulo activo, su pestaña y sus paneles se ven.
//   2. Sin el módulo, se ocultan.
//   3. Si lo apagas estando parado en su pestaña, te devuelve a Resumen.
//   4. Todas las vistas tienen su cargador registrado (si falta uno, tocar esa
//      pestaña revienta con "is not a function").

import { chromium } from 'playwright';

const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 900, height: 700 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));
p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errores.push('console: ' + m.text()); });

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible', { timeout: 20000 });

// ---- 1 y 2: encender y apagar el módulo ----
for (const activo of [true, false]) {
  const r = await p.evaluate((on) => {
    MODULOS_ACTIVOS = on ? new Set(['mensajeria']) : new Set();  // eslint-disable-line no-undef
    aplicarModulos();                                            // eslint-disable-line no-undef
    const oculto = (sel) => document.querySelector(sel).classList.contains('oculto');
    return {
      pestana: !oculto('#pestanas button[data-vista="mensajeria"]'),
      panel: !oculto('#panel-mensajeria-resumen'),
    };
  }, activo);
  const etiqueta = activo ? 'con módulo   ' : 'sin módulo   ';
  if (r.pestana !== activo) errores.push(`${etiqueta}: la pestaña deberia ${activo ? 'verse' : 'ocultarse'}`);
  if (r.panel !== activo) errores.push(`${etiqueta}: el panel de Resumen deberia ${activo ? 'verse' : 'ocultarse'}`);
  console.log(`  ${etiqueta} pestaña:${r.pestana ? 'visible' : 'oculta '}  panel:${r.panel ? 'visible' : 'oculto '}`);
}

// ---- 3: apagarlo estando parado en su pestaña devuelve a Resumen ----
const caida = await p.evaluate(() => {
  MODULOS_ACTIVOS = new Set(['mensajeria']);   // eslint-disable-line no-undef
  aplicarModulos();                            // eslint-disable-line no-undef
  document.querySelector('#pestanas button[data-vista="mensajeria"]').click();
  const antes = document.querySelector('#pestanas button.activa').dataset.vista;
  MODULOS_ACTIVOS = new Set();                 // eslint-disable-line no-undef
  aplicarModulos();                            // eslint-disable-line no-undef
  return { antes, despues: document.querySelector('#pestanas button.activa').dataset.vista };
});
if (caida.antes !== 'mensajeria') errores.push('no se pudo pararse en la pestaña de mensajeria');
if (caida.despues !== 'resumen') errores.push(`al apagar el modulo deberia caer en resumen, cayo en "${caida.despues}"`);
console.log(`  apagarlo estando dentro: ${caida.antes} -> ${caida.despues}`);

// ---- 4: toda vista tiene cargador ----
const cargadores = await p.evaluate(() => {
  const vistas = [...document.querySelectorAll('#pestanas button[data-vista]')].map((b) => b.dataset.vista);
  return vistas.map((v) => ({ vista: v, tiene: typeof CARGADORES[v] === 'function' })); // eslint-disable-line no-undef
});
for (const c of cargadores) {
  if (!c.tiene) errores.push(`la vista "${c.vista}" no tiene cargador registrado en CARGADORES`);
}
console.log(`  cargadores registrados: ${cargadores.filter((c) => c.tiene).length} de ${cargadores.length}` +
  ` (${cargadores.map((c) => c.vista).join(', ')})`);

await nav.close();
console.log(errores.length
  ? '\nERRORES:\n' + errores.join('\n')
  : '\nOK — el sistema de funcionalidades opcionales responde bien en los cuatro casos.');
process.exit(errores.length ? 1 : 0);
