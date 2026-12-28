import { chromium } from 'playwright';
const SALIDA = process.argv[2] || '.';
const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 1200, height: 900 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible');
await p.fill('#login-usuario', process.env.U);
await p.fill('#login-pass', process.env.P);
await p.click('#form-login button[type="submit"]');
await p.waitForSelector('#res-tarjetas .tarjeta', { timeout: 15000 });

// crear un movimiento para luego borrarlo
await p.click('nav button[data-vista="movimientos"]');
await p.waitForSelector('#mov-cards');
await p.click('#btn-nuevo-mov');
await p.waitForSelector('#dlg-mov[open]');
await p.selectOption('#form-mov [name=tipo]', 'gasto');
await p.fill('#form-mov [name=concepto]', 'BorrarToast');
await p.fill('#form-mov [name=monto]', '10000');
await p.selectOption('#form-mov [name=mes]', '7');
await p.click('#form-mov button[value="guardar"]');
await p.waitForSelector('.mov-item:has-text("BorrarToast")');

// click eliminar -> debe abrir el DIÁLOGO propio (no el nativo)
await p.click('.mov-item:has-text("BorrarToast") [data-accion="eliminar"]');
await p.waitForSelector('#dlg-confirmar[open]', { timeout: 5000 });
const msg = await p.textContent('#confirmar-msg');
const btnPeligro = await p.locator('#confirmar-si').getAttribute('class');
if (!/BorrarToast/.test(msg)) errores.push('el diálogo no muestra el mensaje esperado');
if (!/btn-peligro-solido/.test(btnPeligro || '')) errores.push('el botón de eliminar no está en rojo (peligro)');
await p.screenshot({ path: `${SALIDA}/70-confirmar.png` });

// cancelar (Esc/Cancelar no borra)
await p.click('#confirmar-no');
await p.waitForTimeout(300);
if (!(await p.locator('.mov-item:has-text("BorrarToast")').count())) errores.push('Cancelar borró el movimiento (no debía)');

// ahora sí confirmar el borrado
await p.click('.mov-item:has-text("BorrarToast") [data-accion="eliminar"]');
await p.waitForSelector('#dlg-confirmar[open]');
await p.click('#confirmar-si');
await p.waitForTimeout(500);
if (await p.locator('.mov-item:has-text("BorrarToast")').count()) errores.push('Confirmar no borró el movimiento');

// cambiar contraseña -> debe salir un TOAST (no alert)
await p.click('#btn-usuario');
await p.waitForSelector('#dlg-password[open]');
await p.fill('#form-password [name=actual]', process.env.P);
await p.fill('#form-password [name=nueva]', 'nuevaClaveToast');
await p.click('#form-password button[value="guardar"]');
await p.waitForSelector('.toast.visible', { timeout: 5000 });
const toastMsg = await p.locator('.toast').first().textContent();
if (!/actualizada/i.test(toastMsg)) errores.push('no apareció el toast de contraseña: ' + toastMsg);
await p.screenshot({ path: `${SALIDA}/71-toast.png` });

await nav.close();
console.log('Mensaje del diálogo:', msg.slice(0, 50));
console.log('Toast:', toastMsg);
console.log(errores.length ? 'ERRORES:\n' + errores.join('\n') : '✅ Diálogo de confirmación y toasts funcionan.');
process.exit(errores.length ? 1 : 0);
