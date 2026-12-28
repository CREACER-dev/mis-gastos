// Verifica el botón de tema claro/oscuro: que tema.js corra (CSP), alterne y persista.
import { chromium } from 'playwright';
const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 1180, height: 820 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));
// El 401 de /api/sesion antes del login es esperado. Un error de CSP sí importa.
p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errores.push('console: ' + m.text()); });

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible', { timeout: 20000 });

// 1) tema.js corrió (si la CSP lo bloqueara, no habría data-theme)
const temaInicial = await p.getAttribute('html', 'data-theme');
if (temaInicial !== 'light' && temaInicial !== 'dark') errores.push('tema.js no aplicó data-theme (posible bloqueo CSP): ' + temaInicial);

// 2) Forzar CLARO y capturar
await p.evaluate(() => window.alternarTema(document.getElementById('btn-tema')));
let ahora = await p.getAttribute('html', 'data-theme');
if (ahora === 'dark') { await p.evaluate(() => window.alternarTema(document.getElementById('btn-tema'))); }
await p.waitForTimeout(350);
await p.screenshot({ path: 'migracion/tema_claro.png' });

// 3) Alternar a OSCURO: debe cambiar el atributo y guardarse en localStorage
await p.evaluate(() => window.alternarTema(document.getElementById('btn-tema')));
ahora = await p.getAttribute('html', 'data-theme');
const guardado = await p.evaluate(() => localStorage.getItem('tema'));
if (ahora !== 'dark') errores.push('al alternar no quedó en oscuro: ' + ahora);
if (guardado !== 'oscuro') errores.push('no se guardó la preferencia en localStorage: ' + guardado);
await p.waitForTimeout(350);
await p.screenshot({ path: 'migracion/tema_oscuro.png' });

// 4) Persistencia: al recargar debe seguir oscuro sin volver a elegir
await p.reload();
await p.waitForSelector('#login.visible');
const trasRecargar = await p.getAttribute('html', 'data-theme');
if (trasRecargar !== 'dark') errores.push('la preferencia no persistió al recargar: ' + trasRecargar);

await nav.close();
console.log('inicial:', temaInicial, '| tras alternar:', ahora, '| guardado:', guardado, '| tras recargar:', trasRecargar);
console.log(errores.length ? 'ERRORES:\n' + errores.join('\n') : 'OK — el botón de tema aplica, alterna, guarda y persiste. Sin errores de CSP/JS.');
process.exit(errores.length ? 1 : 0);
