// Smoke del módulo mensajeria.js (calendario + arqueo + meta) tras la división
import { chromium } from 'playwright';
const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 1280, height: 950 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));
p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errores.push('console: ' + m.text()); });

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible');
await p.fill('#login-usuario', process.env.U);
await p.fill('#login-pass', process.env.P);
await p.click('#form-login button[type="submit"]');
await p.waitForSelector('#res-tarjetas .tarjeta', { timeout: 15000 });

await p.click('nav button[data-vista="mensajeria"]');
await p.waitForSelector('#calendario .cal-dia');
await p.selectOption('#men-mes', '7');
await p.waitForTimeout(400);

// 1) Registrar un ingreso del día 15 vía el botón +
await p.click('.btn-mas[data-fecha="2026-07-15"][data-tipo="ingreso"]');
await p.waitForSelector('#dlg-item[open]');
await p.fill('#form-item [name=monto]', '55000');
await p.click('#form-item button[value="guardar"]');
await p.waitForSelector('.cat-total[data-fecha="2026-07-15"][data-tipo="ingreso"]');
const dia15 = await p.locator('.cat-total[data-fecha="2026-07-15"][data-tipo="ingreso"]').textContent();
if (!/55\.000/.test(dia15)) errores.push('el registro del día no aparece: ' + dia15);

// 2) Los totales del mes reflejan el ingreso
const totales = await p.textContent('#men-totales');
if (!/55\.000/.test(totales)) errores.push('los totales no reflejan el ingreso');

// 3) El arqueo: crear franjas sugeridas y ver el descuadre
await p.click('#btn-franjas-sugeridas');
await p.waitForTimeout(500);
const nFranjas = await p.locator('#arqueo-franjas .franja').count();
if (nFranjas < 5) errores.push('las franjas sugeridas no se crearon: ' + nFranjas);
const arqueo = await p.textContent('#arqueo-resumen');
if (!/Total en mano/.test(arqueo)) errores.push('el arqueo no renderiza');

// 4) La meta del mes calcula (gasolina + factor)
await p.fill('#meta-gasolina', '20000');
await p.waitForTimeout(400);
const meta = await p.textContent('#meta-resultado');
if (!/(Entre semana|cubierto)/i.test(meta)) errores.push('la meta no renderiza: ' + meta.slice(0, 60));

await nav.close();
console.log('Día 15:', dia15.trim(), '| Franjas:', nFranjas);
console.log(errores.length ? 'ERRORES:\n' + errores.join('\n') : '✅ Mensajería (calendario + arqueo + meta) funciona tras la división.');
process.exit(errores.length ? 1 : 0);
