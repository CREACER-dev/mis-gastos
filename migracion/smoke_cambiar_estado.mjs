// Prueba del estado de un movimiento (OK / PDT) en la pestaña Movimientos.
//
//   - Un clic en el chip de la tabla del mes lo cambia, en los dos sentidos
//     (PDT -> OK y OK -> PDT), pero solo después de confirmar.
//   - Lo que se crea nace en PDT, y "sin marcar" ya no existe.
//
// Lo que más importa aquí son las defensas contra los cambios por error:
//   - el clic abre una pregunta que nombra el movimiento, su mes y su monto;
//   - los dos sentidos se preguntan distinto, y devolver a PDT va en rojo;
//   - el botón de aceptar arranca apagado, así un doble clic no confirma solo;
//   - Esc y Enter cancelan (el foco queda en Cancelar);
//   - el servidor solo cambia el estado, y solo en movimientos del propio usuario.
//
// Como smoke_comida.mjs, crea sus propias cuentas de prueba con la clave de
// invitación local y al final borra los movimientos que creó.
//
//   node migracion/smoke_cambiar_estado.mjs
//
// Solo corre contra el servidor LOCAL: nunca toca producción.
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8787';
const CLAVE = 'prueba123';
const MARCA = 'PruebaEstado';
const ANIO = new Date().getFullYear();
const MES = 2;
const NOMBRE_MES = 'Febrero';

const errores = [];
const revisar = (cond, queDebia) => { if (!cond) errores.push(queDebia); };

// Cada cuenta lleva sus propias galletas: hacen falta dos para comprobar que
// una no puede tocar los movimientos de la otra.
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
for (const [pedir, usuario, nombre] of [[yo, 'prueba_estado', 'Prueba estado'], [otro, 'prueba_estado_b', 'Prueba estado B']]) {
  const sesion = await entrar(pedir, usuario, nombre);
  if (sesion.estado !== 200) {
    console.log(`\n  No se pudo entrar con la cuenta de prueba (HTTP ${sesion.estado}: ${sesion.cuerpo.error || ''}).`);
    console.log('  Esta prueba necesita el servidor LOCAL con la clave de invitación de .dev.vars.\n');
    process.exit(sesion.estado === 503 ? 0 : 1);
  }
}

const listar = async () => (await yo(`/api/movimientos?anio=${ANIO}&mes=${MES}&q=${MARCA}`)).cuerpo.filter((m) => m.id);
const leer = async (id) => (await listar()).find((m) => m.id === id);
const ponerEstado = (pedir, id, cuerpo) =>
  pedir(`/api/movimientos/${id}/estado`, { method: 'PUT', body: JSON.stringify(cuerpo) });
const CAMPOS = ['anio', 'mes', 'tipo', 'monto', 'concepto', 'nota'];
const soloCambioElEstado = (antes, despues, que) => {
  for (const campo of CAMPOS) {
    revisar(despues[campo] === antes[campo], `${que} cambió "${campo}": ${antes[campo]} -> ${despues[campo]}`);
  }
};

// Partir siempre de cero, para que la prueba se pueda correr las veces que sea
for (const m of await listar()) await yo('/api/movimientos/' + m.id, { method: 'DELETE' });

const datos = (tipo, concepto, monto, extra = {}) =>
  ({ anio: ANIO, mes: MES, tipo, monto, concepto: `${MARCA} ${concepto}`, nota: null, ...extra });
const crear = async (...a) => (await yo('/api/movimientos', { method: 'POST', body: JSON.stringify(datos(...a)) })).cuerpo.id;
const idArriendo = await crear('gasto', 'arriendo', 800000, { estado: 'PDT', nota: 'esta nota no debe cambiar' });
const idInternet = await crear('gasto', 'internet', 75000, { estado: 'OK' });
const idSueldo = await crear('ingreso', 'sueldo', 1200000, { estado: 'PDT' });

// ---- 1. el servidor: lo nuevo nace en PDT y el estado nunca queda vacío ----
const idSinDecir = await crear('gasto', 'sin decir estado', 1000);
revisar((await leer(idSinDecir)).estado === 'PDT', 'lo que se crea sin decir el estado debería quedar en PDT');
const idVacio = await crear('gasto', 'estado vacio', 1000, { estado: null });
revisar((await leer(idVacio)).estado === 'PDT', 'lo que se crea con el estado vacío debería quedar en PDT');
const inventado = await yo('/api/movimientos', { method: 'POST', body: JSON.stringify(datos('gasto', 'inventado', 1000, { estado: 'PAGADO' })) });
revisar(inventado.estado === 400, `crear con un estado inventado debería dar 400 y dio ${inventado.estado}`);
// Al editar no hay valor por defecto: un estado vacío se rechaza en vez de
// cambiarle el estado a la fila sin que nadie lo haya pedido.
const editar = (cuerpo) => yo('/api/movimientos/' + idInternet, { method: 'PUT', body: JSON.stringify(cuerpo) });
for (const [extra, caso] of [[{ estado: null }, 'el estado vacío'], [{}, 'sin estado'], [{ estado: 'PAGADO' }, 'un estado inventado']]) {
  const r = await editar(datos('gasto', 'internet', 75000, extra));
  revisar(r.estado === 400, `editar con ${caso} debería dar 400 y dio ${r.estado}`);
}
revisar((await editar(datos('gasto', 'internet', 75000, { estado: 'OK' }))).estado === 200, 'editar con un estado válido debería funcionar');
revisar((await leer(idInternet)).estado === 'OK', 'una edición rechazada cambió el estado igualmente');

// ---- 2. el cambio rápido: solo OK o PDT, solo movimientos propios, solo con sesión ----
for (const [cuerpo, caso] of [[{ estado: 'PAGADO' }, 'un estado inventado'], [{ estado: 'ok' }, '"ok" en minúscula'],
  [{ estado: null }, 'el estado vacío'], [{}, 'un cuerpo sin estado']]) {
  const r = await ponerEstado(yo, idArriendo, cuerpo);
  revisar(r.estado === 400, `con ${caso} debería responder 400 y respondió ${r.estado}`);
}
revisar((await ponerEstado(yo, 999999999, { estado: 'OK' })).estado === 404, 'un movimiento que no existe debería dar 404');
revisar((await ponerEstado(yo, 'abc', { estado: 'OK' })).estado === 404, 'un id que no es número debería dar 404');
revisar((await ponerEstado(anonimo, idArriendo, { estado: 'OK' })).estado === 401, 'sin sesión debería dar 401');
const ajeno = await ponerEstado(otro, idArriendo, { estado: 'OK' });
revisar(ajeno.estado === 404, `otra cuenta debería recibir 404 al tocar un movimiento ajeno y recibió ${ajeno.estado}`);
revisar((await leer(idArriendo)).estado === 'PDT', 'alguna de las peticiones rechazadas cambió el estado igualmente');
for (const id of [idSinDecir, idVacio]) await yo('/api/movimientos/' + id, { method: 'DELETE' });

// ---- la tabla del mes, en el navegador ----
async function probarTabla(p) {
  await p.goto(BASE);
  await p.waitForSelector('#login.visible', { timeout: 20000 });
  await p.fill('#login-usuario', 'prueba_estado');
  await p.fill('#login-pass', CLAVE);
  await p.click('#form-login button[type="submit"]');
  await p.waitForSelector('#login:not(.visible)', { state: 'attached' });
  await p.click('#pestanas button[data-vista="movimientos"]');

  const fila = (cual) => p.locator(`.mov-item:has-text("${MARCA} ${cual}")`);
  const chip = (cual) => fila(cual).locator('.m-estado [data-accion="estado"]');
  const pendiente = async () => (await p.textContent('#mov-totales')).replace(/\s+/g, ' ');

  // El año en curso ya viene elegido; falta el mes. Cada cambio de filtro vuelve
  // a pedir y a dibujar la lista, así que hay que esperar esa respuesta antes de
  // agarrar elementos, o se quedan apuntando a filas que el dibujado reemplaza.
  await p.waitForFunction((anio) => document.querySelector('#mov-anio').value === anio, String(ANIO));
  await chip('arriendo').waitFor();
  const listaDelMes = p.waitForResponse((r) => r.url().includes(`/api/movimientos?anio=${ANIO}&mes=${MES}`));
  await p.selectOption('#mov-mes', String(MES));
  await listaDelMes;
  await p.waitForTimeout(300);

  // El diálogo avisa de su cierre con un evento que llega un instante después;
  // abrir otro antes de que llegue haría que ese aviso atrasado cerrara el nuevo.
  // Una persona nunca va tan rápido, pero la prueba sí.
  const confirmacionCerrada = async () => {
    await p.waitForSelector('#dlg-confirmar:not([open])', { state: 'attached' });
    await p.waitForTimeout(150);
  };

  // Pulsa el chip y, de un tirón y dentro de la página, mide el instante exacto
  // de abrir: incluye el segundo clic de un doble clic, cayendo justo sobre el
  // botón de aceptar.
  const pulsar = (cual) => chip(cual).evaluate((boton) => {
    boton.click();
    const si = document.querySelector('#confirmar-si');
    const apagado = si.disabled;
    si.click();
    return {
      apagado,
      abierto: document.querySelector('#dlg-confirmar').open,
      editor: document.querySelector('#dlg-mov').open,
      foco: document.activeElement ? document.activeElement.id : '',
      mensaje: document.querySelector('#confirmar-msg').textContent,
      boton: si.textContent,
      peligro: si.classList.contains('btn-peligro-solido'),
    };
  });
  const defensasAlAbrir = (r, sentido) => {
    revisar(r.abierto, `${sentido}: el clic en el chip debería abrir la confirmación`);
    revisar(!r.editor, `${sentido}: el clic en el chip abrió la ventana de editar (no debía)`);
    revisar(r.apagado, `${sentido}: el botón de aceptar debería arrancar apagado`);
    revisar(r.foco === 'confirmar-no', `${sentido}: el foco debería quedar en Cancelar y quedó en "${r.foco}"`);
  };

  // ---- 3. los dos chips son botones y miden lo mismo ----
  for (const cual of ['arriendo', 'internet']) {
    revisar((await chip(cual).evaluate((el) => el.tagName)) === 'BUTTON', `el chip de ${cual} debería ser un <button>`);
  }
  revisar((await chip('arriendo').textContent()) === 'PDT' && (await chip('internet').textContent()) === 'OK',
    'los chips deberían decir PDT y OK');
  const altoPdt = (await chip('arriendo').boundingBox()).height;
  const altoOk = (await chip('internet').boundingBox()).height;
  revisar(Math.abs(altoPdt - altoOk) <= 1, `el chip PDT (${altoPdt}px) y el OK (${altoOk}px) deberían medir lo mismo de alto`);
  await p.locator('.mes-card').first().screenshot({ path: 'migracion/cambiar_estado_tabla.png' });

  // ---- 4. PDT -> OK: pregunta antes de cambiar, y un doble clic no confirma solo ----
  const aOk = await pulsar('arriendo');
  console.log('  PDT -> OK:', aOk.mensaje);
  defensasAlAbrir(aOk, 'PDT -> OK');
  revisar(aOk.mensaje.includes(`${MARCA} arriendo`) && aOk.mensaje.includes(`${NOMBRE_MES} ${ANIO}`) &&
    /800\.000/.test(aOk.mensaje) && /como OK \(pagado\)/.test(aOk.mensaje),
    'la pregunta debería nombrar el concepto, el mes, el monto y decir "como OK (pagado)": ' + aOk.mensaje);
  revisar(aOk.boton === 'Marcar OK' && !aOk.peligro, 'el botón debería decir "Marcar OK" y no ir en rojo');
  if (aOk.abierto) await p.screenshot({ path: 'migracion/cambiar_estado_a_ok.png' });

  await p.waitForTimeout(700);
  revisar((await leer(idArriendo)).estado === 'PDT', 'un doble clic sobre el chip PDT confirmó el cambio sin querer');
  revisar(await p.locator('#dlg-confirmar[open]').count() === 1, 'el doble clic cerró la confirmación');
  revisar(await p.locator('#confirmar-si').isEnabled(), 'el botón de aceptar no se activó pasado el instante de espera');

  // ---- 5. cancelar no cambia nada: ni Esc ni Enter (el foco está en Cancelar) ----
  await p.keyboard.press('Escape');
  await confirmacionCerrada();
  revisar((await leer(idArriendo)).estado === 'PDT', 'Esc cambió el estado (no debía)');
  await chip('arriendo').click();
  await p.waitForSelector('#dlg-confirmar[open]');
  await p.waitForSelector('#confirmar-si:enabled');
  await p.keyboard.press('Enter');
  await confirmacionCerrada();
  revisar((await leer(idArriendo)).estado === 'PDT', 'Enter confirmó el cambio (debía cancelar)');

  // ---- 6. confirmar sí cambia: PDT -> OK, y nada más ----
  let antes = await leer(idArriendo);
  revisar(/Pendiente por pagar\s*\$\s?800\.000/.test(await pendiente()), 'los totales deberían mostrar $ 800.000 pendientes antes de marcar');
  await chip('arriendo').click();
  await p.click('#confirmar-si'); // Playwright espera solo a que el botón se active
  await fila('arriendo').locator('.m-estado .chip.ok').waitFor();
  await confirmacionCerrada();
  let despues = await leer(idArriendo);
  revisar(despues.estado === 'OK', `tras confirmar debería quedar en OK y quedó en ${despues.estado}`);
  soloCambioElEstado(antes, despues, 'marcar OK');
  revisar(!/Pendiente por pagar/.test(await pendiente()), 'los totales siguen mostrando pendiente tras marcar el único gasto PDT');

  // ---- 7. OK -> PDT: mismo cuidado, pero se pregunta distinto y va en rojo ----
  const aPdt = await pulsar('internet');
  console.log('  OK -> PDT:', aPdt.mensaje);
  defensasAlAbrir(aPdt, 'OK -> PDT');
  revisar(aPdt.mensaje.includes(`${MARCA} internet`) && aPdt.mensaje.includes(`${NOMBRE_MES} ${ANIO}`) &&
    /75\.000/.test(aPdt.mensaje) && /^¿Devolver /.test(aPdt.mensaje) && /a PDT \(pendiente\)/.test(aPdt.mensaje),
    'la pregunta debería empezar por "¿Devolver", nombrar el movimiento y decir "a PDT (pendiente)": ' + aPdt.mensaje);
  revisar(aPdt.boton === 'Volver a PDT' && aPdt.peligro, 'el botón debería decir "Volver a PDT" e ir en rojo');
  if (aPdt.abierto) await p.screenshot({ path: 'migracion/cambiar_estado_a_pdt.png' });
  await p.waitForTimeout(700);
  revisar((await leer(idInternet)).estado === 'OK', 'un doble clic sobre el chip OK lo devolvió a PDT sin querer');
  await p.keyboard.press('Escape');
  await confirmacionCerrada();
  revisar((await leer(idInternet)).estado === 'OK', 'Esc devolvió el movimiento a PDT (no debía)');

  antes = await leer(idInternet);
  await chip('internet').click();
  await p.click('#confirmar-si');
  await fila('internet').locator('.m-estado .chip.pdt').waitFor();
  await confirmacionCerrada();
  despues = await leer(idInternet);
  revisar(despues.estado === 'PDT', `tras confirmar debería quedar en PDT y quedó en ${despues.estado}`);
  soloCambioElEstado(antes, despues, 'devolver a PDT');
  revisar(/Pendiente por pagar\s*\$\s?75\.000/.test(await pendiente()), 'los totales deberían mostrar $ 75.000 pendientes tras devolver el gasto a PDT');

  // ---- 8. un ingreso pendiente se pregunta como "recibido" ----
  await chip('sueldo').click();
  await p.waitForSelector('#dlg-confirmar[open]');
  const preguntaIngreso = await p.textContent('#confirmar-msg');
  revisar(/recibido/.test(preguntaIngreso) && !/pagado/.test(preguntaIngreso),
    'en un ingreso la pregunta debería decir "recibido": ' + preguntaIngreso);
  await p.click('#confirmar-no');
  await confirmacionCerrada();

  // ---- 9. el formulario: lo nuevo nace en PDT y "sin marcar" ya no existe ----
  const estadoDelFormulario = () => p.evaluate(() => {
    const s = document.querySelector('#form-mov [name=estado]');
    return { valor: s.value, opciones: [...s.options].map((o) => o.value).join(',') };
  });
  await p.click('#btn-nuevo-mov');
  await p.waitForSelector('#dlg-mov[open]');
  let formulario = await estadoDelFormulario();
  revisar(formulario.valor === 'PDT', `al agregar, el estado debería venir en PDT y vino en "${formulario.valor}"`);
  revisar(formulario.opciones === 'PDT,OK', `las opciones de estado deberían ser solo PDT y OK: ${formulario.opciones}`);
  await p.fill('#form-mov [name=concepto]', `${MARCA} nuevo`);
  await p.fill('#form-mov [name=monto]', '12345');
  await p.click('#form-mov button[value="guardar"]');
  await chip('nuevo').waitFor();
  const nuevo = (await listar()).find((m) => m.concepto === `${MARCA} nuevo`);
  revisar(nuevo && nuevo.estado === 'PDT', 'lo creado desde el formulario sin tocar el estado debería quedar en PDT');
  revisar((await chip('nuevo').textContent()) === 'PDT', 'lo recién creado debería mostrar el chip PDT');

  // editar uno que está en OK muestra OK, y volver a "+ Agregar" regresa a PDT
  await fila('arriendo').locator('[data-accion="editar"]').click();
  await p.waitForSelector('#dlg-mov[open]');
  formulario = await estadoDelFormulario();
  revisar(formulario.valor === 'OK', `al editar un movimiento en OK, el formulario debería mostrar OK y mostró "${formulario.valor}"`);
  await p.click('#form-mov button[value="cancelar"]');
  await p.waitForSelector('#dlg-mov:not([open])', { state: 'attached' });
  await p.click('#btn-nuevo-mov');
  await p.waitForSelector('#dlg-mov[open]');
  formulario = await estadoDelFormulario();
  revisar(formulario.valor === 'PDT', 'tras editar uno en OK, "+ Agregar" debería volver a proponer PDT');
  await p.click('#form-mov button[value="cancelar"]');
  await p.waitForSelector('#dlg-mov:not([open])', { state: 'attached' });

  // ---- 10. las demás confirmaciones siguen igual: sin espera y, al eliminar, en rojo ----
  const alEliminar = await fila('nuevo').locator('[data-accion="eliminar"]').evaluate((boton) => {
    boton.click();
    const si = document.querySelector('#confirmar-si');
    return { apagado: si.disabled, peligro: si.classList.contains('btn-peligro-solido'), texto: si.textContent };
  });
  revisar(!alEliminar.apagado, 'la confirmación de eliminar arrancó con el botón apagado (no debía)');
  revisar(alEliminar.peligro && alEliminar.texto === 'Eliminar', 'la confirmación de eliminar debería seguir en rojo y decir "Eliminar"');
  await p.click('#confirmar-no');
  await confirmacionCerrada();
  revisar(Boolean(nuevo && await leer(nuevo.id)), 'Cancelar borró el movimiento (no debía)');

  // ---- 11. la espera de una confirmación no se cuela en la siguiente ----
  // Directo contra confirmar(), con esperas largas para que no dependa de la
  // velocidad del equipo: A se cancela con su temporizador aún corriendo.
  const temporizadores = await p.evaluate(async () => {
    const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
    const si = document.querySelector('#confirmar-si');
    const no = document.querySelector('#confirmar-no');
    window.confirmar('A', { retardo: 300 });
    no.click();
    await esperar(50);
    window.confirmar('B', { retardo: 2000 });
    await esperar(700); // el temporizador de A ya habría saltado
    const bSigueApagado = si.disabled;
    no.click();
    await esperar(50);
    window.confirmar('C'); // sin espera, con el temporizador de B todavía pendiente
    const cEncendido = !si.disabled;
    no.click();
    await esperar(50);
    return { bSigueApagado, cEncendido };
  });
  revisar(temporizadores.bSigueApagado, 'el temporizador de una confirmación cancelada encendió el botón de la siguiente');
  revisar(temporizadores.cEncendido, 'una confirmación sin espera arrancó con el botón apagado');
}

const nav = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const p = await (await nav.newContext({ viewport: { width: 1200, height: 900 }, locale: 'es-CO' })).newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errores.push('JS: ' + e));
  await probarTabla(p);
} catch (e) {
  // Si un paso se queda esperando algo que no llega, que no se pierda lo que
  // ya se había detectado: suele ser la causa de que no llegue.
  errores.push('la prueba se interrumpió: ' + String(e.message || e).split('\n')[0]);
} finally {
  await nav.close();
  for (const m of await listar()) await yo('/api/movimientos/' + m.id, { method: 'DELETE' });
}

console.log(errores.length ? 'ERRORES:\n' + errores.join('\n')
  : 'OK — el estado cambia con un clic en los dos sentidos, solo tras confirmar; lo nuevo nace en PDT.');
process.exit(errores.length ? 1 : 0);
