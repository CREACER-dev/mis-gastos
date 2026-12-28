// Comprueba el panel "Meta del mes" en sus tres formas de trabajo.
//
// No hace falta iniciar sesión: se inyecta el estado a mano y se llama a la
// función real de pintado, igual que hace smoke_estado.mjs.
//
// Verifica que en cada modo se listen SOLO los tipos de día que se trabajan,
// que el selector de rendimiento del finde aparezca solo cuando aplica, y deja
// una captura por modo en migracion/meta_<modo>.png para revisarlas a ojo.

import { chromium } from 'playwright';

const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 520, height: 760 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));
p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errores.push('console: ' + m.text()); });

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible', { timeout: 20000 });

const ESPERADO = {
  todos: { semana: true, finde: true, factor: true },
  semana: { semana: true, finde: false, factor: false },
  finde: { semana: false, finde: true, factor: false },
};

for (const modo of ['todos', 'semana', 'finde']) {
  const r = await p.evaluate((m) => {
    // Estado de partida: faltan 600.000 y estamos en el mes en curso
    const hoy = new Date();
    document.querySelector('#men-anio').innerHTML =
      `<option value="${hoy.getFullYear()}">${hoy.getFullYear()}</option>`;
    document.querySelector('#men-mes').innerHTML =
      `<option value="${hoy.getMonth() + 1}">mes</option>`;
    balanceMesMeta = -600000;      // eslint-disable-line no-undef
    itemsMes = [];                 // eslint-disable-line no-undef
    AJUSTES.gasolina_dia = 20000;  // eslint-disable-line no-undef
    AJUSTES.factor_finde = 2;      // eslint-disable-line no-undef
    AJUSTES.modo_trabajo = m;      // eslint-disable-line no-undef
    document.querySelector('#meta-modo').value = m;
    aplicarModoMeta();             // eslint-disable-line no-undef
    renderMeta();                  // eslint-disable-line no-undef

    // Hacer visible la pestaña (las vistas se muestran con la clase "activa")
    // y apartar el login, que tapa la pantalla mientras no hay sesión.
    document.querySelectorAll('.vista').forEach((v) => v.classList.remove('activa'));
    document.querySelector('#vista-mensajeria').classList.add('activa');
    document.querySelector('#login')?.classList.remove('visible');
    const texto = document.querySelector('#meta-resultado').textContent;
    return {
      semana: texto.includes('Entre semana'),
      finde: texto.includes('Fines de semana y festivos'),
      factor: !document.querySelector('#campo-meta-factor').classList.contains('oculto'),
      texto: texto.replace(/\s+/g, ' ').trim().slice(0, 200),
    };
  }, modo);

  const esp = ESPERADO[modo];
  for (const clave of ['semana', 'finde', 'factor']) {
    if (r[clave] !== esp[clave]) {
      errores.push(`modo "${modo}": ${clave} deberia ser ${esp[clave]} y es ${r[clave]}`);
    }
  }
  console.log(`  ${modo.padEnd(7)} semana:${r.semana ? 'si' : 'no'}  finde:${r.finde ? 'si' : 'no'}  ` +
    `selector-factor:${r.factor ? 'si' : 'no'}`);
  console.log(`          ${r.texto}`);

  const panel = p.locator('.panel.meta');
  if (await panel.count()) {
    await panel.first().screenshot({ path: `migracion/meta_${modo}.png` }).catch(() => {});
  }
}

await nav.close();
console.log(errores.length
  ? '\nERRORES:\n' + errores.join('\n')
  : '\nOK — los tres modos muestran solo los dias que se trabajan.');
process.exit(errores.length ? 1 : 0);
