// Verifica que la columna de estado (OK/PDT) quede a la DERECHA, tras las acciones.
// Sin login: inyectamos filas con la función real window.filaMov y revisamos el orden.
import { chromium } from 'playwright';
const errores = [];
const nav = await chromium.launch({ channel: 'msedge', headless: true });
const p = await (await nav.newContext({ viewport: { width: 900, height: 620 }, locale: 'es-CO' })).newPage();
p.on('pageerror', (e) => errores.push('JS: ' + e));
p.on('console', (m) => { if (m.type() === 'error' && !/401/.test(m.text())) errores.push('console: ' + m.text()); });

await p.goto('http://127.0.0.1:8787');
await p.waitForSelector('#login.visible', { timeout: 20000 });

const orden = await p.evaluate(() => {
  const muestras = [
    { id: 1, tipo: 'gasto', concepto: 'Arriendo', monto: 800000, estado: 'PDT', gastado: 0, parciales: 0 },
    { id: 2, tipo: 'gasto', concepto: 'Internet', monto: 75000, estado: 'OK', gastado: 0, parciales: 0 },
    { id: 3, tipo: 'ingreso', concepto: 'Sueldo quincena', monto: 1200000, estado: '' },
  ];
  const cont = document.createElement('div');
  cont.id = 'demo-mov';
  cont.style = 'position:fixed;top:20px;left:20px;width:430px;background:var(--surface);padding:16px 18px;border:1px solid var(--border);border-radius:12px;z-index:9999';
  cont.innerHTML = '<div class="mov-col mov-col-gastos">' + muestras.map(window.filaMov).join('') + '</div>';
  document.body.appendChild(cont);
  const fila = cont.querySelector('.mov-item'); // la de Arriendo (PDT)
  return [...fila.children].map((el) => el.className.split(' ')[0]);
});

await p.waitForTimeout(200);
await p.locator('#demo-mov').screenshot({ path: 'migracion/estado_despues.png' });

const iAcc = orden.indexOf('m-acciones');
const iEst = orden.indexOf('m-estado');
if (iEst === -1) errores.push('no se encontró .m-estado en la fila');
if (iEst < iAcc) errores.push('el estado NO quedó tras las acciones: ' + orden.join(','));

await nav.close();
console.log('orden de la fila (izq→der):', orden.join('  |  '));
console.log(errores.length ? 'ERRORES:\n' + errores.join('\n') : 'OK — el estado (OK/PDT) quedó a la derecha, después de Editar/Eliminar.');
process.exit(errores.length ? 1 : 0);
