// Verifica el formateo de dinero en vivo: al escribir "50000" el campo muestra
// "50.000" (con $) PERO numeroDinero() entrega 50000 para guardar. Sin login:
// abrimos cada diálogo con showModal y tecleamos de verdad (eventos reales).
import { chromium } from 'playwright';
const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 1180, height: 860 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));
p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errores.push('console: ' + m.text()); });

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible', { timeout: 20000 }); // init.js ya corrió activarCamposDinero

// Prueba un campo: abre el diálogo, teclea, y comprueba formato visible + número real
async function probar(dialogo, selector, esperadoVisible, esperadoNumero, conSigno = true) {
  await p.evaluate((d) => document.getElementById(d).showModal(), dialogo);
  const inp = p.locator(selector);
  if (conSigno) {
    const signos = await p.locator(`${selector} >> xpath=ancestor::span[contains(@class,"campo-dinero")]//span[contains(@class,"signo-peso")]`).count();
    if (!signos) errores.push(`${selector}: falta el adorno "$"`);
  }
  await inp.click();
  await inp.fill('');
  await inp.type(String(esperadoNumero), { delay: 15 });
  const visible = await inp.inputValue();
  const numero = await p.evaluate((s) => window.numeroDinero(document.querySelector(s).value), selector);
  if (visible !== esperadoVisible) errores.push(`${selector}: muestra "${visible}" (esperaba "${esperadoVisible}")`);
  if (numero !== esperadoNumero) errores.push(`${selector}: numeroDinero=${numero} (esperaba ${esperadoNumero}) ¡GUARDARÍA MAL!`);
  await p.evaluate((d) => document.getElementById(d).close(), dialogo);
  return { visible, numero };
}

const mov = await probar('dlg-mov', '#form-mov [name=monto]', '50.000', 50000);
await probar('dlg-deuda', '#form-deuda [name=monto_total]', '1.250.000', 1250000);
await probar('dlg-deuda', '#form-deuda [name=saldo]', '300.000', 300000);
await probar('dlg-item', '#form-item [name=monto]', '15.000', 15000);
await probar('dlg-franja', '#form-franja [name=monto]', '80.000', 80000);

// Prueba del CURSOR: escribir 50000, ir al inicio e insertar "1" => "150.000"
await p.evaluate(() => document.getElementById('dlg-mov').showModal());
const im = p.locator('#form-mov [name=monto]');
await im.click(); await im.fill(''); await im.type('50000', { delay: 15 });
await im.press('Home'); await im.type('1', { delay: 15 });
const caret = await im.inputValue();
if (caret !== '150.000') errores.push(`cursor al inicio: quedó "${caret}" (esperaba "150.000")`);
await p.screenshot({ path: 'migracion/dinero_dialogo.png' });
await p.evaluate(() => document.getElementById('dlg-mov').close());

// meta-gasolina (recuadro propio con "$" en el HTML): formatea y tiene data-dinero listo
const meta = await p.evaluate(() => {
  const m = document.getElementById('meta-gasolina');
  m.value = '20000'; window.formatearEnVivo(m);
  const signo = m.closest('.campo-meta').querySelector('.signo-peso');
  return { valor: m.value, listo: m.dataset.dineroListo === '1', tieneSigno: !!signo, num: window.numeroDinero(m.value) };
});
if (meta.valor !== '20.000') errores.push(`meta-gasolina muestra "${meta.valor}"`);
if (meta.num !== 20000) errores.push(`meta-gasolina numeroDinero=${meta.num}`);
if (!meta.tieneSigno) errores.push('meta-gasolina sin "$"');
if (!meta.listo) errores.push('meta-gasolina sin listener (data-dinero)');

await nav.close();
console.log('movimiento:', mov.visible, '-> guarda', mov.numero);
console.log('meta:', meta.valor, '-> guarda', meta.num, '| $:', meta.tieneSigno, '| cursor-al-inicio:', caret);
console.log(errores.length ? 'ERRORES:\n' + errores.join('\n') : 'OK — muestra miles con $ y guarda el entero correcto en todos los campos. Cursor estable.');
process.exit(errores.length ? 1 : 0);
