// Captura la pestaña Comida para revisarla a ojo, sin necesidad de sesión:
// se inyecta el estado a mano y se llama a la función real de pintado, igual
// que hacen smoke_estado.mjs y smoke_meta.mjs.
//
// Deja migracion/comida_hoy.png y migracion/comida_sin_meta.png.
// Comprueba además el ancho de los botones táctiles: la regla de esta pestaña
// es que nada de lo que se toca baje de 48px, porque se usa con guante puesto.

import { chromium } from 'playwright';

const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
// 360px de ancho: un teléfono pequeño, que es el caso difícil
const p = await (await nav.newContext({ viewport: { width: 380, height: 900 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));
p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errores.push('console: ' + m.text()); });

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible', { timeout: 20000 });

const ESTADO = (conMeta) => ({
  fecha: '2026-08-16',
  hoyReal: '2026-08-16',
  franjaAhora: 'almuerzo',
  franjas: ['desayuno', 'almuerzo', 'cena', 'algo'],
  registros: [
    { id: 1, franja: 'desayuno', nombre: 'Arepa con huevo', peso: 'normal', porcion: 1, kcal: 350, estimado: 0 },
    { id: 2, franja: 'almuerzo', nombre: 'Corrientazo', peso: 'normal', porcion: 1, kcal: 700, estimado: 0 },
    { id: 3, franja: 'algo', nombre: 'Tinto', peso: 'liviano', porcion: 2, kcal: 40, estimado: 0 },
  ],
  favoritos: {
    desayuno: [{ id: 10, nombre: 'Arepa con huevo', peso: 'normal', kcal: 350, fijado: 0, usos: 8 }],
    almuerzo: [
      { id: 20, nombre: 'Corrientazo', peso: 'normal', kcal: 700, fijado: 1, usos: 12 },
      { id: 21, nombre: 'Arroz con pollo', peso: 'normal', kcal: 700, fijado: 0, usos: 5 },
      { id: 22, nombre: 'Sancocho', peso: 'normal', kcal: 600, fijado: 0, usos: 3 },
      { id: 23, nombre: 'Bandeja paisa', peso: 'pesado', kcal: 1200, fijado: 0, usos: 2 },
      { id: 24, nombre: 'Sopa de guineo', peso: 'liviano', kcal: null, fijado: 0, usos: 1 },
    ],
    cena: [{ id: 30, nombre: 'Sopa', peso: 'liviano', kcal: 300, fijado: 0, usos: 4 }],
    algo: [{ id: 40, nombre: 'Tinto', peso: 'liviano', kcal: 20, fijado: 0, usos: 20 }],
  },
  sugerido: { id: 20, nombre: 'Corrientazo' },
  meta: conMeta ? 2000 : null,
  modo: 'kcal',
  estimacion: {
    desayuno: { liviano: 250, normal: 400, pesado: 600 },
    almuerzo: { liviano: 450, normal: 700, pesado: 1000 },
    cena: { liviano: 300, normal: 500, pesado: 750 },
    algo: { liviano: 100, normal: 200, pesado: 350 },
  },
});

for (const [conMeta, archivo] of [[true, 'comida_hoy'], [false, 'comida_sin_meta']]) {
  const r = await p.evaluate(({ estado }) => {
    comidaHoy = estado;         // eslint-disable-line no-undef
    franjaAbierta = 'almuerzo'; // eslint-disable-line no-undef
    renderComidaHoy();          // eslint-disable-line no-undef
    renderTiraResumen();        // eslint-disable-line no-undef
    document.querySelectorAll('.vista').forEach((v) => v.classList.remove('activa'));
    document.querySelector('#vista-alimentacion').classList.add('activa');
    document.querySelector('#login').classList.remove('visible');
    document.querySelector('#tira-comida').classList.remove('oculto');

    // Medir lo táctil: la regla de esta pestaña es 48px mínimo
    const chicos = [];
    for (const el of document.querySelectorAll(
      '#vista-alimentacion button, #tira-comida button')) {
      const alto = el.getBoundingClientRect().height;
      if (alto > 0 && alto < 48) chicos.push(`${el.className || el.tagName}: ${Math.round(alto)}px`);
    }
    const rejilla = document.querySelector('.platos-rejilla');
    return {
      chicos,
      botonesFav: document.querySelectorAll('.plato-btn[data-plato]').length,
      desbordaX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      anchoRejilla: rejilla ? Math.round(rejilla.getBoundingClientRect().width) : 0,
      texto: document.querySelector('#comida-hoy').textContent.replace(/\s+/g, ' ').trim().slice(0, 150),
    };
  }, { estado: ESTADO(conMeta) });

  for (const c of r.chicos) errores.push(`botón táctil por debajo de 48px — ${c}`);
  if (r.desbordaX) errores.push('la página se desborda a lo ancho en 380px');
  console.log(`  ${conMeta ? 'con meta   ' : 'sin meta   '} favoritos:${r.botonesFav}  ` +
    `desborde:${r.desbordaX ? 'SÍ' : 'no'}  táctiles-chicos:${r.chicos.length}`);
  console.log(`              ${r.texto}`);

  await p.locator('#vista-alimentacion').screenshot({ path: `migracion/${archivo}.png` }).catch(() => {});
}

// La tira de un toque, capturada aparte porque vive en Resumen
await p.evaluate(() => {
  document.querySelectorAll('.vista').forEach((v) => v.classList.remove('activa'));
  document.querySelector('#vista-resumen').classList.add('activa');
});
await p.locator('#tira-comida').screenshot({ path: 'migracion/comida_tira.png' }).catch(() => {});

await nav.close();
console.log(errores.length
  ? '\nERRORES:\n' + errores.map((e) => '  - ' + e).join('\n')
  : '\nOK — la pestaña cabe en 380px y todo lo táctil llega a 48px.');
process.exit(errores.length ? 1 : 0);
