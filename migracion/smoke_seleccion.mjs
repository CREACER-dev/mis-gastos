// Prueba del modo «Seleccionar» de Movimientos: marcar varios y aplicarles una
// acción a todos (marcar OK o PDT, cambiar el monto o el concepto, eliminar).
//
// Es donde un error cuesta más, así que lo que más importa aquí:
//   - la barra cuenta siempre lo que de verdad está marcado, y lo que sale de la
//     vista al cambiar un filtro se suelta;
//   - en este modo la fila solo se marca: no edita, ni borra, ni cambia el estado;
//   - cada acción dice antes cuántos son, de qué meses y por cuánto, y un doble
//     clic no la confirma sola;
//   - cada acción toca solo lo suyo y solo lo de su dueño;
//   - eliminar se puede deshacer, y vuelve todo tal como estaba (con sus
//     gastos parciales), pero solo quien borró y solo lo que borró: el servidor
//     sella lo borrado y no acepta nada alterado ni ajeno.
//
// Como smoke_comida.mjs, crea sus propias cuentas de prueba con la clave de
// invitación local y al final borra los movimientos que creó.
//
//   node migracion/smoke_seleccion.mjs
//
// Solo corre contra el servidor LOCAL: nunca toca producción.
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8787';
const CLAVE = 'prueba123';
const MARCA = 'PruebaSeleccion';
const ANIO = new Date().getFullYear() + 4; // un año solo para esta prueba

const errores = [];
const revisar = (cond, queDebia) => { if (!cond) errores.push(queDebia); };

function cliente() {
  const galletas = new Map();
  return async function pedir(ruta, opciones = {}) {
    const r = await fetch(BASE + ruta, {
      ...opciones,
      headers: {
        'Content-Type': 'application/json',
        Origin: BASE,
        Cookie: [...galletas].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(opciones.headers || {}),
      },
    });
    for (const [k, v] of r.headers) {
      if (k.toLowerCase() !== 'set-cookie') continue;
      const [par] = v.split(';');
      const i = par.indexOf('=');
      galletas.set(par.slice(0, i), par.slice(i + 1));
    }
    return { estado: r.status, cuerpo: await r.json().catch(() => ({})) };
  };
}

// Siempre las MISMAS cuentas: si ya existen de una corrida anterior, se entra
// en vez de crear otras, para no llenar la base local de cuentas de prueba.
async function entrar(pedir, usuario, nombre) {
  const login = await pedir('/api/login', { method: 'POST', body: JSON.stringify({ usuario, password: CLAVE }) });
  if (login.estado === 200) return login;
  return pedir('/api/registro', {
    method: 'POST', body: JSON.stringify({ usuario, nombre, password: CLAVE, clave: 'clave-local-de-prueba' }),
  });
}

const yo = cliente();
const otro = cliente();
const anonimo = cliente();
for (const [pedir, usuario, nombre] of [[yo, 'prueba_seleccion', 'Prueba selección'], [otro, 'prueba_seleccion_b', 'Prueba selección B']]) {
  const sesion = await entrar(pedir, usuario, nombre);
  if (sesion.estado !== 200) {
    console.log(`\n  No se pudo entrar con la cuenta de prueba (HTTP ${sesion.estado}: ${sesion.cuerpo.error || ''}).`);
    console.log('  Esta prueba necesita el servidor LOCAL con la clave de invitación de .dev.vars.\n');
    process.exit(sesion.estado === 503 ? 0 : 1);
  }
}

const post = (cuerpo) => ({ method: 'POST', body: JSON.stringify(cuerpo) });
const listar = async () => (await yo(`/api/movimientos?anio=${ANIO}`)).cuerpo.filter((m) => m.id);
const parcialesDe = async (id) => (await yo(`/api/movimientos/${id}/items`)).cuerpo;
const editar = (pedir, ids, cambios) => pedir('/api/movimientos/lote/editar', post({ ids, cambios }));
const eliminar = (pedir, ids) => pedir('/api/movimientos/lote/eliminar', post({ ids }));
const restaurar = (pedir, cuerpo) => pedir('/api/movimientos/lote/restaurar', post(cuerpo));
const limpiar = async () => {
  const ids = (await listar()).map((m) => m.id);
  if (ids.length) await eliminar(yo, ids);
};
const SIN_ESTADO = ['id', 'anio', 'mes', 'tipo', 'monto', 'concepto', 'nota'];
const igualSalvo = (a, b, salvo) => SIN_ESTADO.concat('estado').filter((k) => !salvo.includes(k)).every((k) => a[k] === b[k]);

// Enero: arriendo (PDT), mercado (OK, con dos gastos parciales) y un sueldo (PDT).
// Febrero: arriendo (PDT) y mercado (PDT). Marzo: arriendo (OK).
async function sembrar() {
  const m = (mes, concepto, monto, estado, tipo = 'gasto') =>
    ({ anio: ANIO, mes, tipo, monto, concepto: `${MARCA} ${concepto}`, estado, nota: concepto === 'mercado' ? 'nota del mercado' : null });
  await yo('/api/movimientos/lote', post({ movimientos: [
    m(1, 'arriendo', 800000, 'PDT'), m(1, 'mercado', 600000, 'OK'), m(1, 'sueldo', 2000000, 'PDT', 'ingreso'),
    m(2, 'arriendo', 800000, 'PDT'), m(2, 'mercado', 610000, 'PDT'),
    m(3, 'arriendo', 800000, 'OK'),
  ] }));
  const filas = await listar();
  const de = (mes, concepto) => filas.find((x) => x.mes === mes && x.concepto === `${MARCA} ${concepto}`);
  const ids = {
    eneArriendo: de(1, 'arriendo').id, eneMercado: de(1, 'mercado').id, eneSueldo: de(1, 'sueldo').id,
    febArriendo: de(2, 'arriendo').id, febMercado: de(2, 'mercado').id, marArriendo: de(3, 'arriendo').id,
  };
  for (const [concepto, monto] of [['carne', 45000], ['arroz', 12000]]) {
    await yo(`/api/movimientos/${ids.eneMercado}/items`, post({ fecha: `${ANIO}-01-10`, concepto, monto }));
  }
  return ids;
}

await limpiar();
let ID = await sembrar();
const por = async () => Object.fromEntries((await listar()).map((m) => [m.id, m]));

// ---- 1. editar varios: solo lo pedido, solo lo propio, todo o nada ----
for (const [ids, cambios, caso] of [
  [undefined, { estado: 'OK' }, 'sin ids'], [[], { estado: 'OK' }, 'con la lista vacía'], [[1.5], { estado: 'OK' }, 'con un id que no es entero'],
  [[ID.eneArriendo], {}, 'sin cambios'], [[ID.eneArriendo], { estado: 'PAGADO' }, 'con un estado inventado'],
  [[ID.eneArriendo], { monto: -1 }, 'con un monto negativo'], [[ID.eneArriendo], { monto: '100' }, 'con un monto que es texto'],
  [[ID.eneArriendo], { concepto: '   ' }, 'con el concepto vacío'], [[ID.eneArriendo], { concepto: 'x'.repeat(121) }, 'con un concepto de 121 letras'],
]) {
  const r = await editar(yo, ids, cambios);
  revisar(r.estado === 400, `editar ${caso} debería dar 400 y dio ${r.estado}`);
}
revisar((await editar(anonimo, [ID.eneArriendo], { estado: 'OK' })).estado === 401, 'editar varios sin sesión debería dar 401');
let antes = await por();
const ajeno = await editar(otro, Object.values(ID), { estado: 'OK', monto: 1, concepto: 'robado' });
revisar(ajeno.estado === 200 && ajeno.cuerpo.cambiados === 0, `otra cuenta no debería cambiar nada: ${ajeno.estado} ${JSON.stringify(ajeno.cuerpo)}`);
let ahora = await por();
revisar(Object.keys(antes).every((id) => igualSalvo(antes[id], ahora[id], [])), 'una edición rechazada o ajena cambió algo');

let r = await editar(yo, [ID.eneArriendo, ID.febArriendo, 999999999], { estado: 'OK' });
revisar(r.cuerpo.cambiados === 2, `marcar OK dos (más un id que no existe) debería cambiar 2 y cambió ${r.cuerpo.cambiados}`);
ahora = await por();
revisar(ahora[ID.eneArriendo].estado === 'OK' && ahora[ID.febArriendo].estado === 'OK' && ahora[ID.febMercado].estado === 'PDT' &&
  Object.keys(antes).every((id) => igualSalvo(antes[id], ahora[id], ['estado'])), 'marcar OK debería cambiar solo el estado de esos dos');

r = await editar(yo, [ID.eneArriendo, ID.febArriendo, ID.marArriendo], { monto: 900000 });
ahora = await por();
revisar(r.cuerpo.cambiados === 3 && [ID.eneArriendo, ID.febArriendo, ID.marArriendo].every((id) => ahora[id].monto === 900000 &&
  ahora[id].concepto === `${MARCA} arriendo`) && ahora[ID.eneMercado].monto === 600000, 'cambiar el monto debería tocar solo el monto de esos tres');
r = await editar(yo, [ID.marArriendo], { monto: 0 });
revisar(r.cuerpo.cambiados === 1 && (await por())[ID.marArriendo].monto === 0, 'un monto de cero debería poder ponerse');
r = await editar(yo, [ID.eneMercado, ID.febMercado], { concepto: `  ${MARCA} supermercado  ` });
ahora = await por();
revisar(r.cuerpo.cambiados === 2 && ahora[ID.eneMercado].concepto === `${MARCA} supermercado` && ahora[ID.febMercado].concepto === `${MARCA} supermercado` &&
  ahora[ID.eneMercado].nota === 'nota del mercado' && ahora[ID.eneMercado].estado === 'OK', 'cambiar el concepto debería tocar solo el concepto (y sin espacios de sobra)');
revisar((await parcialesDe(ID.eneMercado)).length === 2, 'cambiar el concepto soltó los gastos parciales');

// ---- 2. eliminar varios y deshacerlo ----
for (const [ids, caso] of [[undefined, 'sin ids'], [[], 'con la lista vacía'], [['3'], 'con un id que es texto']]) {
  const x = await eliminar(yo, ids);
  revisar(x.estado === 400, `eliminar ${caso} debería dar 400 y dio ${x.estado}`);
}
revisar((await eliminar(anonimo, [ID.eneMercado])).estado === 401, 'eliminar varios sin sesión debería dar 401');
const ajenoBorra = await eliminar(otro, Object.values(ID));
revisar(ajenoBorra.estado === 200 && ajenoBorra.cuerpo.eliminados === 0 && (await listar()).length === 6, 'otra cuenta no debería poder borrar nada');

antes = await por();
const parcialesAntes = JSON.stringify(await parcialesDe(ID.eneMercado));
const baja = (await eliminar(yo, [ID.eneMercado, ID.febMercado])).cuerpo;
revisar(baja.eliminados === 2 && baja.movimientos?.length === 2 && baja.items?.length === 2 &&
  typeof baja.deshacer?.vence === 'number' && typeof baja.deshacer?.sello === 'string',
  'eliminar debería devolver los 2 movimientos, sus 2 parciales y el sello para deshacer: ' + JSON.stringify(baja).slice(0, 200));
revisar((await listar()).length === 4 && (await parcialesDe(ID.eneMercado)).length === 0, 'tras eliminar deberían quedar 4 movimientos y ningún parcial del borrado');

// el servidor solo restaura lo que él mismo selló, a quien lo borró
const alterado = { ...baja, movimientos: baja.movimientos.map((m, i) => (i ? m : { ...m, monto: 1 })) };
const inventado = { ...baja, movimientos: [...baja.movimientos, { ...baja.movimientos[0], id: 987654321 }] };
const prorrogado = { ...baja, deshacer: { ...baja.deshacer, vence: baja.deshacer.vence + 3600000 } };
const sinParciales = { ...baja, items: [] };
for (const [cuerpo, caso] of [[{}, 'vacío'], [alterado, 'con un monto alterado'], [inventado, 'con una fila añadida'],
  [prorrogado, 'con el vencimiento corrido'], [sinParciales, 'sin sus parciales'], [{ ...baja, deshacer: {} }, 'sin sello']]) {
  const x = await restaurar(yo, cuerpo);
  revisar(x.estado === 400, `restaurar algo ${caso} debería dar 400 y dio ${x.estado}`);
}
revisar((await restaurar(otro, baja)).estado === 400, 'otra cuenta no debería poder restaurar lo que borré yo');
revisar((await restaurar(anonimo, baja)).estado === 401, 'restaurar sin sesión debería dar 401');
revisar((await listar()).length === 4, 'un intento de restaurar rechazado creó movimientos');

r = await restaurar(yo, baja);
revisar(r.estado === 200 && r.cuerpo.restaurados === 2 && r.cuerpo.parciales === 2, `deshacer debería restaurar 2 y 2 parciales: ${r.estado} ${JSON.stringify(r.cuerpo)}`);
ahora = await por();
revisar(Object.keys(antes).length === Object.keys(ahora).length && Object.keys(antes).every((id) => igualSalvo(antes[id], ahora[id], [])),
  'tras deshacer, los movimientos deberían quedar exactamente como estaban (mismos ids incluidos)');
revisar(JSON.stringify(await parcialesDe(ID.eneMercado)) === parcialesAntes, 'tras deshacer, los gastos parciales deberían volver tal cual');
revisar((await restaurar(yo, baja)).estado === 409, 'deshacer dos veces lo mismo debería dar 409');
console.log('  servidor: edita y elimina solo lo propio, y solo restaura lo que él mismo selló');

// ---- el modo «Seleccionar», en el navegador ----
await limpiar();
ID = await sembrar();

async function probarEnNavegador(p) {
  await p.goto(BASE);
  await p.waitForSelector('#login.visible', { timeout: 20000 });
  await p.fill('#login-usuario', 'prueba_seleccion');
  await p.fill('#login-pass', CLAVE);
  await p.click('#form-login button[type="submit"]');
  await p.waitForSelector('#login:not(.visible)', { state: 'attached' });
  await p.click('#pestanas button[data-vista="movimientos"]');
  const delAnio = p.waitForResponse((x) => x.url().endsWith(`/api/movimientos?anio=${ANIO}`));
  await p.selectOption('#mov-anio', String(ANIO));
  await delAnio;
  await p.waitForFunction(() => document.querySelectorAll('.mes-card').length === 3);

  const MES = { 1: 'Enero', 2: 'Febrero', 3: 'Marzo' };
  const tarjeta = (mes) => p.locator('.mes-card', { has: p.locator('h3', { hasText: `${MES[mes]} ${ANIO}` }) });
  const fila = (mes, concepto) => tarjeta(mes).locator('.mov-item', { hasText: `${MARCA} ${concepto}` });
  const tocar = (mes, concepto) => fila(mes, concepto).locator('.m-concepto-txt').click();
  const texto = (sel) => p.evaluate((s) => document.querySelector(s).textContent.replace(/\s+/g, ' ').trim(), sel);
  const cuenta = () => texto('#sel-cuenta');
  const esperarCuenta = (t) => p.waitForFunction((x) => document.querySelector('#sel-cuenta').textContent.replace(/\s+/g, ' ').trim() === x, t);
  const marcadas = () => p.evaluate(() => document.querySelectorAll('#mov-cards .m-sel:checked').length);
  const hayAviso = (re) => p.waitForFunction((fuente) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(fuente).test(t.textContent)), re.source);
  const accion = (cual) => p.click(`#sel-barra [data-sel="${cual}"]`);
  const VACIO = 'Toca los movimientos que quieras seleccionar';
  const confirmacionCerrada = async () => {
    await p.waitForSelector('#dlg-confirmar:not([open])', { state: 'attached' });
    await p.waitForTimeout(150);
  };
  // Deja pasar dos cuadros: lo que tarda la página en recolocarse al cambiar de tamaño
  const asentar = () => p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  // Pulsa una acción y mide, de un tirón, el instante de abrir la confirmación:
  // incluye el segundo clic de un doble clic, cayendo sobre el botón de aceptar.
  const pulsarAccion = (cual) => p.evaluate((c) => {
    document.querySelector(`#sel-barra [data-sel="${c}"]`).click();
    const si = document.querySelector('#confirmar-si');
    const apagado = si.disabled;
    si.click();
    return {
      apagado, abierto: document.querySelector('#dlg-confirmar').open,
      foco: document.activeElement ? document.activeElement.id : '',
      // el "$" y la cifra van unidos por un espacio que no parte línea: se normaliza
      mensaje: document.querySelector('#confirmar-msg').textContent.replace(/\s+/g, ' '), boton: si.textContent,
      rojo: si.classList.contains('btn-peligro-solido'),
    };
  }, cual);

  // ---- 3. entrar al modo: la fila deja de editar y pasa a marcarse ----
  let vista = await p.evaluate(() => ({
    casillas: getComputedStyle(document.querySelector('#mov-cards .m-sel')).display,
    atajo: getComputedStyle(document.querySelector('#mov-cards .m-sel-mes')).display,
    barra: !document.querySelector('#sel-barra').classList.contains('oculto'),
  }));
  revisar(vista.casillas === 'none' && vista.atajo === 'none' && !vista.barra, 'fuera del modo no deberían verse casillas, atajos ni barra: ' + JSON.stringify(vista));

  await p.click('#btn-seleccionar');
  vista = await p.evaluate(() => ({
    casillas: getComputedStyle(document.querySelector('#mov-cards .m-sel')).display,
    acciones: getComputedStyle(document.querySelector('#mov-cards .m-acciones')).display,
    barra: !document.querySelector('#sel-barra').classList.contains('oculto'),
    apagados: [...document.querySelectorAll('#sel-barra [data-sel]')].every((b) => b.disabled),
    boton: document.querySelector('#btn-seleccionar').textContent,
  }));
  revisar(vista.casillas !== 'none' && vista.acciones === 'none' && vista.barra && vista.apagados && vista.boton === 'Salir de selección',
    'al entrar al modo deberían verse casillas y barra, sin los botones de la fila y con las acciones apagadas: ' + JSON.stringify(vista));
  revisar((await cuenta()) === VACIO, 'sin nada marcado, la barra debería invitar a marcar');

  await tocar(1, 'arriendo');
  await esperarCuenta('1 seleccionado: 1 gasto por $ 800.000');
  revisar(await fila(1, 'arriendo').evaluate((f) => f.classList.contains('seleccionada') && f.querySelector('.m-sel').checked),
    'la fila tocada debería quedar marcada');
  // tocar el chip de estado no cambia el estado: desmarca la fila, y no abre nada
  await fila(1, 'arriendo').locator('.m-estado').click();
  await esperarCuenta(VACIO);
  revisar(!(await p.locator('dialog[open]').count()), 'en el modo de selección, tocar el chip abrió un diálogo');
  revisar((await por())[ID.eneArriendo].estado === 'PDT', 'en el modo de selección, tocar el chip cambió el estado');
  // la casilla, pulsada directamente, también marca y desmarca
  await fila(1, 'arriendo').locator('.m-sel').click();
  await esperarCuenta('1 seleccionado: 1 gasto por $ 800.000');
  await fila(1, 'mercado').locator('.m-sel').click();
  await esperarCuenta('2 seleccionados: 2 gastos por $ 1.400.000');
  await fila(1, 'mercado').locator('.m-sel').click();
  await esperarCuenta('1 seleccionado: 1 gasto por $ 800.000');
  // el resumen del desglose ("queda … · gastado …") abre normalmente su ventana:
  // en este modo también se limita a marcar la fila
  await fila(1, 'mercado').locator('.m-desglose').click();
  await esperarCuenta('2 seleccionados: 2 gastos por $ 1.400.000');
  revisar(!(await p.locator('dialog[open]').count()), 'en el modo de selección, tocar el desglose abrió su ventana');
  await fila(1, 'mercado').locator('.m-desglose').click();
  await esperarCuenta('1 seleccionado: 1 gasto por $ 800.000');

  // ---- 4. los atajos ----
  await accion('mismo');
  await esperarCuenta('3 seleccionados: 3 gastos por $ 2.400.000');
  await hayAviso(/Se sumaron 2 movimientos con el mismo concepto/);
  await tarjeta(1).locator('.m-sel-mes').click();
  await esperarCuenta('5 seleccionados: 4 gastos por $ 3.000.000 y 1 ingreso por $ 2.000.000');
  revisar((await tarjeta(1).locator('.m-sel-mes').textContent()) === 'Quitar el mes' && (await marcadas()) === 5,
    'con el mes entero marcado, su atajo debería decir "Quitar el mes" y haber 5 casillas marcadas');
  await tarjeta(1).locator('.m-sel-mes').click();
  await esperarCuenta('2 seleccionados: 2 gastos por $ 1.600.000');

  // lo que sale de la vista se suelta: al filtrar por febrero solo queda el de febrero
  let lista = p.waitForResponse((x) => x.url().includes(`/api/movimientos?anio=${ANIO}&mes=2`));
  await p.selectOption('#mov-mes', '2');
  await lista;
  await esperarCuenta('1 seleccionado: 1 gasto por $ 800.000');
  lista = p.waitForResponse((x) => x.url().endsWith(`/api/movimientos?anio=${ANIO}`));
  await p.selectOption('#mov-mes', '');
  await lista;
  await p.waitForFunction(() => document.querySelectorAll('.mes-card').length === 3);
  revisar((await cuenta()) === '1 seleccionado: 1 gasto por $ 800.000' && (await marcadas()) === 1,
    'al volver a ver todos los meses no debería reaparecer lo que se soltó');

  // ---- 5. marcar OK varios: dice cuántos cambian de verdad y pide confirmación ----
  await accion('mismo'); // febrero (PDT) + enero (PDT) + marzo (ya en OK)
  await esperarCuenta('3 seleccionados: 3 gastos por $ 2.400.000');
  const aOk = await pulsarAccion('ok');
  console.log('  marcar OK:', aOk.mensaje);
  revisar(aOk.abierto && aOk.apagado && aOk.foco === 'confirmar-no', 'marcar OK: fallan las defensas al abrir la confirmación');
  revisar(aOk.mensaje.startsWith('¿Marcar como OK 2 movimientos?') && aOk.mensaje.includes('2 gastos por $ 1.600.000') &&
    aOk.mensaje.includes(`de Enero ${ANIO} a Febrero ${ANIO}`) && aOk.mensaje.includes(`"${MARCA} arriendo"`) && aOk.mensaje.includes('(Otro ya está en OK.)'),
    'la pregunta debería decir que cambian 2, por cuánto, de qué meses y qué concepto: ' + aOk.mensaje);
  revisar(aOk.boton === 'Marcar 2 en OK' && !aOk.rojo, 'el botón debería decir "Marcar 2 en OK" y no ir en rojo');
  await p.waitForTimeout(700);
  revisar((await por())[ID.eneArriendo].estado === 'PDT' && await p.locator('#dlg-confirmar[open]').count() === 1,
    'un doble clic sobre "Marcar OK" confirmó el cambio sin querer');
  await p.keyboard.press('Escape');
  await confirmacionCerrada();
  revisar((await por())[ID.eneArriendo].estado === 'PDT' && (await marcadas()) === 3, 'cancelar no debería cambiar nada ni soltar la selección');

  await accion('ok');
  await p.click('#confirmar-si');
  await hayAviso(/2 movimientos quedaron en OK/);
  await esperarCuenta(VACIO);
  let datos = await por();
  revisar([ID.eneArriendo, ID.febArriendo, ID.marArriendo].every((id) => datos[id].estado === 'OK') && datos[ID.febMercado].estado === 'PDT',
    'tras confirmar, los tres arriendos deberían estar en OK y lo demás igual');
  await confirmacionCerrada();
  await fila(1, 'arriendo').locator('.chip.ok').waitFor();

  // si todo lo marcado ya está en ese estado, lo dice y no pregunta
  await tocar(1, 'arriendo');
  await esperarCuenta('1 seleccionado: 1 gasto por $ 800.000');
  await accion('ok');
  await hayAviso(/Todo lo seleccionado ya está en OK/);
  revisar(!(await p.locator('dialog[open]').count()), 'marcar OK lo que ya está en OK no debería preguntar nada');

  // devolver a PDT: otra pregunta, y en rojo
  const aPdt = await pulsarAccion('pdt');
  revisar(aPdt.abierto && aPdt.apagado && aPdt.mensaje.startsWith('¿Devolver a PDT 1 movimiento?') && aPdt.boton === 'Volver 1 a PDT' && aPdt.rojo,
    'devolver a PDT debería preguntarse distinto y en rojo: ' + JSON.stringify(aPdt));
  await p.click('#confirmar-si');
  await hayAviso(/1 movimiento quedó en PDT/);
  await esperarCuenta(VACIO);
  revisar((await por())[ID.eneArriendo].estado === 'PDT', 'tras confirmar, el arriendo de enero debería volver a PDT');
  await confirmacionCerrada();
  await fila(1, 'arriendo').locator('.chip.pdt').waitFor();

  // ---- 6. cambiar el monto de varios ----
  await tocar(1, 'arriendo');
  await accion('mismo');
  await esperarCuenta('3 seleccionados: 3 gastos por $ 2.400.000');
  antes = await por();
  await accion('monto');
  await p.waitForSelector('#dlg-lote[open]');
  let lote = await p.evaluate(() => ({
    titulo: document.querySelector('#dlg-lote-titulo').textContent,
    boton: document.querySelector('#lote-guardar').textContent, apagado: document.querySelector('#lote-guardar').disabled,
    monto: !document.querySelector('#lote-campo-monto').classList.contains('oculto'),
    concepto: !document.querySelector('#lote-campo-concepto').classList.contains('oculto'),
  }));
  revisar(lote.titulo === 'Cambiar el monto de 3 movimientos' && lote.boton === 'Cambiar' && lote.apagado && lote.monto && !lote.concepto,
    'el diálogo de monto debería abrir con el botón apagado y solo el campo de monto: ' + JSON.stringify(lote));
  await p.fill('#form-lote [name=monto]', '950000');
  await p.waitForFunction(() => document.querySelector('#lote-guardar').textContent === 'Cambiar 3' && !document.querySelector('#lote-guardar').disabled);
  const efecto = await texto('#lote-efecto');
  revisar(/Cada uno quedará en \$\s?950\.000/.test(efecto) && /hoy suman \$\s?2\.400\.000/.test(efecto) && /pasarán a sumar \$\s?2\.850\.000/.test(efecto),
    'el diálogo debería decir en cuánto queda cada uno y cómo cambia la suma: ' + efecto);
  await p.locator('#dlg-lote').screenshot({ path: 'migracion/seleccion_monto.png' });
  await p.click('#lote-guardar');
  await p.waitForSelector('#dlg-lote:not([open])', { state: 'attached' });
  await hayAviso(/3 movimientos cambiados/);
  await esperarCuenta(VACIO);
  datos = await por();
  revisar([ID.eneArriendo, ID.febArriendo, ID.marArriendo].every((id) => datos[id].monto === 950000) &&
    Object.keys(antes).every((id) => igualSalvo(antes[id], datos[id], ['monto'])), 'cambiar el monto debería tocar solo el monto de los tres arriendos');
  revisar(datos[ID.eneMercado].monto === 600000, 'cambiar el monto tocó un movimiento que no estaba marcado');

  // ---- 7. cambiar el concepto de varios ----
  await fila(1, 'arriendo').locator('.m-monto', { hasText: '950.000' }).waitFor();
  await tocar(1, 'mercado');
  await tocar(2, 'mercado');
  await esperarCuenta('2 seleccionados: 2 gastos por $ 1.210.000');
  await accion('concepto');
  await p.waitForSelector('#dlg-lote[open]');
  await p.fill('#form-lote [name=concepto]', `${MARCA} supermercado`);
  await p.waitForFunction(() => document.querySelector('#lote-guardar').textContent === 'Cambiar 2' && !document.querySelector('#lote-guardar').disabled);
  revisar((await texto('#lote-efecto')) === `Los 2 pasarán a llamarse "${MARCA} supermercado".`, 'el diálogo debería decir cómo se van a llamar: ' + await texto('#lote-efecto'));
  await p.click('#lote-guardar');
  await p.waitForSelector('#dlg-lote:not([open])', { state: 'attached' });
  await hayAviso(/2 movimientos cambiados/);
  await esperarCuenta(VACIO);
  datos = await por();
  revisar(datos[ID.eneMercado].concepto === `${MARCA} supermercado` && datos[ID.febMercado].concepto === `${MARCA} supermercado` &&
    datos[ID.eneMercado].estado === 'OK' && datos[ID.eneMercado].nota === 'nota del mercado' && (await parcialesDe(ID.eneMercado)).length === 2,
    'cambiar el concepto debería tocar solo el concepto, sin soltar nota, estado ni parciales');

  // ---- 8. eliminar varios, con aviso del desglose, y deshacerlo ----
  await fila(1, 'supermercado').waitFor();
  await tocar(1, 'supermercado');
  await tocar(2, 'supermercado');
  await tocar(1, 'sueldo');
  await esperarCuenta('3 seleccionados: 2 gastos por $ 1.210.000 y 1 ingreso por $ 2.000.000');
  antes = await por();
  const parcialesAntesDeBorrar = JSON.stringify(await parcialesDe(ID.eneMercado));
  const alBorrar = await pulsarAccion('eliminar');
  console.log('  eliminar:', alBorrar.mensaje);
  revisar(alBorrar.abierto && alBorrar.apagado && alBorrar.foco === 'confirmar-no' && alBorrar.rojo && alBorrar.boton === 'Eliminar 3',
    'eliminar: la confirmación debería abrir en rojo, con "Eliminar 3", apagada y con el foco en Cancelar: ' + JSON.stringify(alBorrar));
  revisar(alBorrar.mensaje.startsWith('¿Eliminar 3 movimientos?') && alBorrar.mensaje.includes('2 gastos por $ 1.210.000 y 1 ingreso por $ 2.000.000') &&
    alBorrar.mensaje.includes(`de Enero ${ANIO} a Febrero ${ANIO}`) && alBorrar.mensaje.includes('Uno tiene desglose de gastos parciales, que también se borra.'),
    'la pregunta debería decir cuántos, por cuánto, de qué meses y avisar del desglose: ' + alBorrar.mensaje);
  await p.screenshot({ path: 'migracion/seleccion_eliminar.png' });
  await p.waitForTimeout(1000);
  revisar((await listar()).length === 6 && await p.locator('#dlg-confirmar[open]').count() === 1, 'un doble clic sobre "Eliminar" borró sin querer');
  await p.keyboard.press('Escape');
  await confirmacionCerrada();
  revisar((await listar()).length === 6 && (await marcadas()) === 3, 'cancelar no debería borrar nada ni soltar la selección');

  await accion('eliminar');
  await p.click('#confirmar-si');
  await hayAviso(/3 movimientos eliminados/);
  await esperarCuenta(VACIO);
  revisar((await listar()).length === 3 && (await parcialesDe(ID.eneMercado)).length === 0, 'tras confirmar deberían quedar 3 movimientos, y ningún parcial del borrado');
  await p.waitForFunction(() => document.querySelectorAll('#mov-cards .mov-item[data-id]').length === 3);
  await p.screenshot({ path: 'migracion/seleccion_deshacer.png' });

  // En un teléfono angosto los botones de la barra se parten en más filas y la
  // barra crece: ni el aviso con «Deshacer» debe quedar montado sobre ella, ni
  // ella tapar la última fila. Y «Deshacer» se pulsa ahí, que es donde aprieta.
  await p.setViewportSize({ width: 320, height: 640 });
  await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await asentar();
  const angosto = await p.evaluate(() => {
    const barra = document.querySelector('#sel-barra').getBoundingClientRect();
    const aviso = document.querySelector('.toast-con-accion').getBoundingClientRect();
    const boton = document.querySelector('.toast-con-accion button');
    const b = boton.getBoundingClientRect();
    const ultima = [...document.querySelectorAll('#mov-cards .mov-item[data-id]')].pop().getBoundingClientRect();
    return {
      altoDeLaBarra: Math.round(barra.height),
      avisoSobreLaBarra: Math.max(0, Math.round(aviso.bottom - barra.top)),
      filaBajoLaBarra: Math.max(0, Math.round(ultima.bottom - barra.top)),
      deshacerAlcanzable: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === boton,
    };
  });
  revisar(angosto.avisoSobreLaBarra === 0 && angosto.filaBajoLaBarra === 0 && angosto.deshacerAlcanzable,
    'en un teléfono angosto, el aviso con "Deshacer" no debería montarse sobre la barra, ni la barra tapar la última fila: ' + JSON.stringify(angosto));

  await p.locator('.toast button', { hasText: 'Deshacer' }).click();
  await hayAviso(/3 movimientos restaurados/);
  await p.waitForFunction(() => document.querySelectorAll('#mov-cards .mov-item[data-id]').length === 6);
  await p.setViewportSize({ width: 1200, height: 900 });
  await asentar();
  datos = await por();
  revisar(Object.keys(antes).length === Object.keys(datos).length && Object.keys(antes).every((id) => igualSalvo(antes[id], datos[id], [])),
    'tras deshacer, los movimientos deberían quedar exactamente como estaban');
  revisar(JSON.stringify(await parcialesDe(ID.eneMercado)) === parcialesAntesDeBorrar, 'tras deshacer, los gastos parciales deberían volver tal cual');

  // ---- 9. salir del modo: todo vuelve a la normalidad ----
  await tocar(3, 'arriendo');
  await esperarCuenta('1 seleccionado: 1 gasto por $ 950.000');
  await p.click('#sel-salir');
  vista = await p.evaluate(() => ({
    casillas: getComputedStyle(document.querySelector('#mov-cards .m-sel')).display,
    barra: !document.querySelector('#sel-barra').classList.contains('oculto'),
    marcadas: document.querySelectorAll('#mov-cards .mov-item.seleccionada').length,
    boton: document.querySelector('#btn-seleccionar').textContent,
  }));
  revisar(vista.casillas === 'none' && !vista.barra && vista.marcadas === 0 && vista.boton === 'Seleccionar',
    'al salir del modo no deberían quedar casillas, barra ni filas marcadas: ' + JSON.stringify(vista));
  await fila(3, 'arriendo').locator('[data-accion="editar"]').click();
  await p.waitForSelector('#dlg-mov[open]');
  await p.click('#form-mov button[value="cancelar"]');
  await p.waitForSelector('#dlg-mov:not([open])', { state: 'attached' });
}

const nav = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const p = await (await nav.newContext({ viewport: { width: 1200, height: 900 }, locale: 'es-CO' })).newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errores.push('JS: ' + e));
  await probarEnNavegador(p);
} catch (e) {
  // Si un paso se queda esperando algo que no llega, que no se pierda lo que
  // ya se había detectado: suele ser la causa de que no llegue.
  errores.push('la prueba se interrumpió: ' + String(e.message || e).split('\n')[0]);
} finally {
  await nav.close();
  await limpiar();
}

console.log(errores.length ? 'ERRORES:\n' + errores.join('\n')
  : 'OK — seleccionar, editar y eliminar varios hace exactamente lo anunciado, y eliminar se puede deshacer.');
process.exit(errores.length ? 1 : 0);
