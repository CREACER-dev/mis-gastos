// Smoke tras los cambios de calidad: login, navegar, crear/editar/borrar
import { chromium } from 'playwright';
const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 1200, height: 900 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));
// El 401 de /api/sesion antes del login es esperado (muestra la pantalla de acceso)
p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errores.push('console: ' + m.text()); });

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible');
await p.fill('#login-usuario', process.env.U);
await p.fill('#login-pass', process.env.P);
await p.click('#form-login button[type="submit"]');
await p.waitForSelector('#res-tarjetas .tarjeta', { timeout: 15000 });

// Recorrer las 4 vistas
for (const v of ['movimientos', 'deudas', 'mensajeria', 'resumen']) {
  await p.click(`nav button[data-vista="${v}"]`);
  await p.waitForTimeout(400);
}

// Crear un movimiento y verlo aparecer (con formato de moneda, que dependía de fmt)
await p.click('nav button[data-vista="movimientos"]');
await p.waitForSelector('#mov-cards');
await p.click('#btn-nuevo-mov');
await p.waitForSelector('#dlg-mov[open]');
await p.selectOption('#form-mov [name=tipo]', 'gasto');
await p.fill('#form-mov [name=concepto]', 'SmokeCalidad');
await p.fill('#form-mov [name=monto]', '33000');
await p.selectOption('#form-mov [name=mes]', '7');
await p.click('#form-mov button[value="guardar"]');
await p.waitForSelector('.mov-item:has-text("SmokeCalidad")');
const conFormato = await p.locator('.mov-item:has-text("SmokeCalidad") .m-monto').textContent();
if (!/33\.000/.test(conFormato)) errores.push('El formato de moneda falló: ' + conFormato);

// Editar
await p.click('.mov-item:has-text("SmokeCalidad") [data-accion="editar"]');
await p.waitForSelector('#dlg-mov[open]');
await p.fill('#form-mov [name=monto]', '44000');
await p.click('#form-mov button[value="guardar"]');
await p.waitForTimeout(500);
const editado = await p.locator('.mov-item:has-text("SmokeCalidad") .m-monto').textContent();
if (!/44\.000/.test(editado)) errores.push('La edición no se reflejó: ' + editado);

// Borrar (usa el diálogo de confirmación propio)
await p.click('.mov-item:has-text("SmokeCalidad") [data-accion="eliminar"]');
await p.waitForSelector('#dlg-confirmar[open]');
await p.click('#confirmar-si');
await p.waitForTimeout(600);
const sigue = await p.locator('.mov-item:has-text("SmokeCalidad")').count();
if (sigue) errores.push('El movimiento no se borró');

await nav.close();
console.log(errores.length ? 'ERRORES:\n' + errores.join('\n') : '✅ Smoke OK — login, navegación, crear/editar/borrar y formato funcionan.');
process.exit(errores.length ? 1 : 0);
