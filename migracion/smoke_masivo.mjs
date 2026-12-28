// Prueba de las altas masivas de movimientos:
//
//   - repetir: el mismo gasto o ingreso en varios meses (desde "+ Agregar");
//   - copiar un mes: llevar los movimientos de un mes a otros ("Copiar mes…").
//
// Lo que más importa aquí:
//   - el lote entra TODO o no entra NADA (una fila inválida no deja medio lote);
//   - el resumen que ve el usuario dice cuántos movimientos saldrán, en qué meses
//     y por cuánto, y lo que se crea es exactamente eso;
//   - lo que ya existe en un mes se omite (si así se pide) y no se duplica;
//   - el botón de aceptar se apaga en cuanto el formulario cambia, hasta que el
//     resumen vuelve a estar al día;
//   - el mes de origen nunca se copia sobre sí mismo.
//
// Como smoke_comida.mjs, crea sus propias cuentas de prueba con la clave de
// invitación local y al final borra los movimientos que creó.
//
//   node migracion/smoke_masivo.mjs
//
// Solo corre contra el servidor LOCAL: nunca toca producción.
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8787';
const CLAVE = 'prueba123';
const MARCA = 'PruebaMasivo';
// Un año que la cuenta no tiene todavía: así se comprueba además que aparece
// en el selector de años después de crear movimientos en él.
const ANIO = new Date().getFullYear() + 3;
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio',
  'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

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
for (const [pedir, usuario, nombre] of [[yo, 'prueba_masivo', 'Prueba masivo'], [otro, 'prueba_masivo_b', 'Prueba masivo B']]) {
  const sesion = await entrar(pedir, usuario, nombre);
  if (sesion.estado !== 200) {
    console.log(`\n  No se pudo entrar con la cuenta de prueba (HTTP ${sesion.estado}: ${sesion.cuerpo.error || ''}).`);
    console.log('  Esta prueba necesita el servidor LOCAL con la clave de invitación de .dev.vars.\n');
    process.exit(sesion.estado === 503 ? 0 : 1);
  }
}

const post = (cuerpo) => ({ method: 'POST', body: JSON.stringify(cuerpo) });
const delAnio = async (pedir, anio) => (await pedir(`/api/movimientos?anio=${anio}`)).cuerpo.filter((m) => m.id);
const lote = (pedir, movimientos) => pedir('/api/movimientos/lote', post({ movimientos }));
const fila = (mes, concepto, monto, extra = {}) =>
  ({ anio: ANIO, mes, tipo: 'gasto', monto, concepto: `${MARCA} ${concepto}`, ...extra });
async function limpiar() {
  for (const anio of [ANIO, ANIO + 1]) {
    for (const m of await delAnio(yo, anio)) await yo('/api/movimientos/' + m.id, { method: 'DELETE' });
  }
}
const deMes = (lista, mes) => lista.filter((m) => m.mes === mes);
const conceptos = (lista) => lista.map((m) => m.concepto.replace(MARCA + ' ', '')).sort().join(',');

// Partir siempre de cero, para que la prueba se pueda correr las veces que sea
await limpiar();

// ---- 1. el servidor: el lote entra todo o no entra nada ----
for (const [cuerpo, caso] of [[{}, 'sin lista'], [{ movimientos: [] }, 'con la lista vacía'], [{ movimientos: 'x' }, 'con algo que no es una lista']]) {
  const r = await yo('/api/movimientos/lote', post(cuerpo));
  revisar(r.estado === 400, `un lote ${caso} debería dar 400 y dio ${r.estado}`);
}
const demasiados = await lote(yo, Array.from({ length: 1001 }, (_, i) => fila(1, 'tope ' + i, 1)));
revisar(demasiados.estado === 400, `un lote de 1001 debería dar 400 y dio ${demasiados.estado}`);
const conUnoMalo = await lote(yo, [fila(1, 'bueno a', 100), fila(13, 'mes imposible', 100), fila(2, 'bueno b', 100)]);
revisar(conUnoMalo.estado === 400 && /Movimiento 2 de 3/.test(conUnoMalo.cuerpo.error || ''),
  `un lote con una fila inválida debería dar 400 señalando cuál: ${conUnoMalo.estado} ${conUnoMalo.cuerpo.error}`);
const estadoMalo = await lote(yo, [fila(1, 'estado inventado', 100, { estado: 'PAGADO' })]);
revisar(estadoMalo.estado === 400, `un lote con un estado inventado debería dar 400 y dio ${estadoMalo.estado}`);
revisar((await lote(anonimo, [fila(1, 'sin sesión', 100)])).estado === 401, 'un lote sin sesión debería dar 401');
revisar((await delAnio(yo, ANIO)).length === 0, 'algún lote rechazado dejó movimientos creados (debía entrar todo o nada)');

const bueno = await lote(yo, [
  fila(3, 'arriendo', 800000),                                    // sin estado: nace en PDT
  fila(5, 'arriendo', 800000, { estado: 'OK', nota: 'ya estaba' }),
]);
revisar(bueno.estado === 201 && bueno.cuerpo.creados === 2 && (bueno.cuerpo.ids || []).length === 2,
  `un lote válido debería crear 2 y devolver sus ids: ${bueno.estado} ${JSON.stringify(bueno.cuerpo)}`);
let anio = await delAnio(yo, ANIO);
revisar(deMes(anio, 3)[0]?.estado === 'PDT' && deMes(anio, 5)[0]?.estado === 'OK' && deMes(anio, 5)[0]?.nota === 'ya estaba',
  'el lote no guardó los estados o la nota como se enviaron');
revisar((await delAnio(otro, ANIO)).length === 0, 'otra cuenta ve los movimientos creados en lote');
const idsPrevios = anio.map((m) => m.id).sort().join(',');
console.log('  servidor: el lote entra todo o nada, con tope, y solo para su dueño');

// ---- los dos flujos, en el navegador ----
async function probarEnNavegador(p) {
  await p.goto(BASE);
  await p.waitForSelector('#login.visible', { timeout: 20000 });
  await p.fill('#login-usuario', 'prueba_masivo');
  await p.fill('#login-pass', CLAVE);
  await p.click('#form-login button[type="submit"]');
  await p.waitForSelector('#login:not(.visible)', { state: 'attached' });
  await p.click('#pestanas button[data-vista="movimientos"]');
  await p.waitForFunction(() => document.querySelector('#mov-anio').options.length > 1);

  const texto = (sel) => p.evaluate((s) => document.querySelector(s).textContent.replace(/\s+/g, ' ').trim(), sel);
  const esperarBoton = (sel, etiqueta) => p.waitForFunction(
    ([s, t]) => { const b = document.querySelector(s); return b.textContent === t && !b.disabled; }, [sel, etiqueta]);
  // El resumen pasa a decir `motivo` en rojo, con el botón apagado. Se espera
  // el texto concreto: el aviso anterior sigue en pantalla hasta que se recalcula.
  const esperarError = (selResumen, selBoton, motivo) => p.waitForFunction(
    ([r, b, m]) => {
      const resumen = document.querySelector(r);
      return resumen.classList.contains('error') && resumen.textContent.includes(m) && document.querySelector(b).disabled;
    }, [selResumen, selBoton, motivo]);
  const aniosDelSelector = () => p.evaluate(() => [...document.querySelector('#mov-anio').options].map((o) => o.value));
  const GUARDAR = '#form-mov button[value="guardar"]';

  revisar(!(await aniosDelSelector()).includes(String(ANIO + 1)), `el año ${ANIO + 1} no debería estar en el selector antes de empezar`);

  // ---- 2. repetir un movimiento en varios meses ----
  await p.click('#btn-nuevo-mov');
  await p.waitForSelector('#dlg-mov[open]');
  let estado = await p.evaluate(() => ({
    ofrece: !document.querySelector('#mov-repetir').classList.contains('oculto'),
    rango: !document.querySelector('#mov-repetir-rango').classList.contains('oculto'),
    boton: document.querySelector('#form-mov button[value="guardar"]').textContent,
  }));
  revisar(estado.ofrece && !estado.rango && estado.boton === 'Guardar',
    'al agregar debería ofrecerse repetir, con el rango oculto y el botón en "Guardar": ' + JSON.stringify(estado));

  await p.fill('#form-mov [name=anio]', String(ANIO));
  await p.selectOption('#form-mov [name=mes]', '1');
  await p.fill('#form-mov [name=concepto]', `${MARCA} arriendo`);
  await p.fill('#form-mov [name=monto]', '800000');
  await p.check('#form-mov [name=repetir]');
  await p.waitForSelector('#mov-repetir-rango:not(.oculto)');
  const hasta = await p.evaluate(() => {
    const f = document.querySelector('#form-mov');
    return `${f.hastaAnio.value}-${f.hastaMes.value}`;
  });
  revisar(hasta === `${ANIO}-12`, `al marcar "Repetir", el final debería proponerse en diciembre de ese año: ${hasta}`);

  // marzo y mayo ya lo tienen: se omiten
  await esperarBoton(GUARDAR, 'Crear 10');
  let resumen = await texto('#mov-repetir-resumen');
  console.log('  repetir:', resumen);
  revisar(/Se crearán 10 movimientos/.test(resumen) && /8\.000\.000 en total/.test(resumen) &&
    resumen.includes(`Se omiten Marzo y Mayo de ${ANIO}, donde ya existe`),
    'el resumen debería anunciar 10 movimientos, el total y los dos meses omitidos: ' + resumen);
  await p.locator('#dlg-mov').screenshot({ path: 'migracion/masivo_repetir.png' });

  await p.uncheck('#form-mov [name=omitir]');
  await esperarBoton(GUARDAR, 'Crear 12');
  resumen = await texto('#mov-repetir-resumen');
  revisar(resumen.includes(`de Enero ${ANIO} a Diciembre ${ANIO}`) && /9\.600\.000 en total/.test(resumen),
    'sin omitir, deberían ser los 12 meses seguidos: ' + resumen);
  await p.check('#form-mov [name=omitir]');
  await esperarBoton(GUARDAR, 'Crear 10');

  // rangos que no valen: el resumen lo dice y el botón queda apagado
  await p.fill('#form-mov [name=hastaAnio]', String(ANIO - 1));
  await esperarError('#mov-repetir-resumen', GUARDAR, 'no puede ser anterior');
  await p.fill('#form-mov [name=hastaAnio]', String(ANIO + 3));
  await esperarError('#mov-repetir-resumen', GUARDAR, 'demasiados meses'); // más de 24
  await p.fill('#form-mov [name=hastaAnio]', String(ANIO));
  await esperarBoton(GUARDAR, 'Crear 10');

  // cualquier cambio apaga el botón AL INSTANTE, antes de recalcular
  const alCambiar = await p.evaluate(() => {
    const f = document.querySelector('#form-mov');
    f.concepto.value += ' x';
    f.concepto.dispatchEvent(new Event('input', { bubbles: true }));
    return f.querySelector('button[value="guardar"]').disabled;
  });
  revisar(alCambiar, 'al cambiar el formulario, el botón debería apagarse al instante');
  await esperarBoton(GUARDAR, 'Crear 12'); // con otro concepto ya no hay nada que omitir
  await p.fill('#form-mov [name=concepto]', `${MARCA} arriendo`);
  await esperarBoton(GUARDAR, 'Crear 10');

  // sin conexión mientras se calcula: lo dice, deja el botón apagado y se
  // recupera solo al siguiente cambio (el año siguiente aún no estaba consultado)
  const listaDeUnAnio = (url) => url.pathname === '/api/movimientos' && !url.searchParams.has('mes');
  await p.route(listaDeUnAnio, (ruta) => ruta.abort());
  await p.fill('#form-mov [name=hastaAnio]', String(ANIO + 1));
  await esperarError('#mov-repetir-resumen', GUARDAR, 'No se pudo consultar');
  await p.unroute(listaDeUnAnio);
  await p.fill('#form-mov [name=hastaAnio]', String(ANIO));
  await esperarBoton(GUARDAR, 'Crear 10');
  await p.fill('#form-mov [name=concepto]', `${MARCA} arriendo`); // deja el foco en el concepto

  // El foco sigue en el concepto: al pulsar el botón, ese campo avisa de un
  // "change" con el mismo valor. Eso no puede apagar el botón en pleno clic.
  await p.click(GUARDAR);
  await p.waitForSelector('#dlg-mov:not([open])', { state: 'attached' });
  const avisos = () => p.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '));
  await p.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /10 movimientos creados/.test(t.textContent)))
    .catch(async () => errores.push('debería avisar de los 10 movimientos creados: ' + await avisos()));
  anio = await delAnio(yo, ANIO);
  revisar(anio.length === 12 && MESES.every((_, i) => deMes(anio, i + 1).length === 1),
    `tras repetir debería haber un movimiento por mes y hay ${anio.length}`);
  const nuevos = anio.filter((m) => !idsPrevios.split(',').includes(String(m.id)));
  revisar(nuevos.length === 10 && nuevos.every((m) => m.estado === 'PDT' && m.monto === 800000 && m.tipo === 'gasto' &&
    m.concepto === `${MARCA} arriendo`), 'los 10 creados deberían ser gastos de $ 800.000 en PDT con ese concepto');
  revisar(deMes(anio, 5)[0].estado === 'OK' && deMes(anio, 5)[0].nota === 'ya estaba', 'repetir tocó un movimiento que ya existía');

  // al editar no se ofrece repetir
  // (hay que esperar a que la tabla quede solo en enero: mientras llega esa
  // lista sigue a la vista la del año, con un arriendo por mes)
  const listaDelAnio = p.waitForResponse((r) => r.url().endsWith(`/api/movimientos?anio=${ANIO}`));
  await p.selectOption('#mov-anio', String(ANIO));
  await listaDelAnio;
  const listaDeEnero = p.waitForResponse((r) => r.url().includes(`/api/movimientos?anio=${ANIO}&mes=1`));
  await p.selectOption('#mov-mes', '1');
  await listaDeEnero;
  await p.waitForFunction(() => document.querySelectorAll('.mes-card').length === 1);
  await p.locator(`.mov-item:has-text("${MARCA} arriendo") [data-accion="editar"]`).click();
  await p.waitForSelector('#dlg-mov[open]');
  estado = await p.evaluate(() => ({
    ofrece: !document.querySelector('#mov-repetir').classList.contains('oculto'),
    boton: document.querySelector('#form-mov button[value="guardar"]').textContent,
    apagado: document.querySelector('#form-mov button[value="guardar"]').disabled,
  }));
  revisar(!estado.ofrece && estado.boton === 'Guardar' && !estado.apagado, 'al editar no debería ofrecerse repetir: ' + JSON.stringify(estado));
  await p.click('#form-mov button[value="cancelar"]');
  await p.waitForSelector('#dlg-mov:not([open])', { state: 'attached' });

  // agregar uno solo sigue igual
  await p.click('#btn-nuevo-mov');
  await p.waitForSelector('#dlg-mov[open]');
  await p.selectOption('#form-mov [name=mes]', '6');
  await p.fill('#form-mov [name=concepto]', `${MARCA} suelto`);
  await p.fill('#form-mov [name=monto]', '5000');
  revisar((await texto(GUARDAR)) === 'Guardar', 'sin marcar "Repetir", el botón debería decir "Guardar"');
  await p.click(GUARDAR);
  await p.waitForSelector('#dlg-mov:not([open])', { state: 'attached' });
  await p.waitForTimeout(400);
  anio = await delAnio(yo, ANIO);
  revisar(anio.length === 13 && conceptos(deMes(anio, 6)) === 'arriendo,suelto', 'agregar uno solo debería crear exactamente uno, en junio');

  // ---- 3. copiar un mes a otros ----
  // enero queda con tres movimientos; el sueldo lleva nota y el mercado está en OK
  await lote(yo, [
    fila(1, 'mercado', 600000, { estado: 'OK' }),
    fila(1, 'sueldo', 2000000, { tipo: 'ingreso', nota: 'nota de enero' }),
  ]);
  const eneroAntes = JSON.stringify(deMes(await delAnio(yo, ANIO), 1).sort((a, b) => a.id - b.id));

  await p.click('#btn-copiar-mes');
  await p.waitForSelector('#dlg-copiar[open]');
  const COPIAR = '#copiar-guardar';
  // por defecto: del mes que se está viendo (enero) al siguiente, donde ya hay arriendo
  await esperarBoton(COPIAR, 'Copiar 2');
  const porDefecto = await p.evaluate(() => {
    const f = document.querySelector('#form-copiar');
    return {
      origen: `${f.anio.value}-${f.mes.value}`, desde: `${f.desdeAnio.value}-${f.desdeMes.value}`,
      hasta: `${f.hastaAnio.value}-${f.hastaMes.value}`,
      casillas: document.querySelectorAll('#copiar-lista input').length,
      marcadas: document.querySelectorAll('#copiar-lista input:checked').length,
    };
  });
  revisar(porDefecto.origen === `${ANIO}-1` && porDefecto.desde === `${ANIO}-2` && porDefecto.hasta === `${ANIO}-2`,
    'por defecto debería copiar del mes que se ve al siguiente: ' + JSON.stringify(porDefecto));
  revisar(porDefecto.casillas === 3 && porDefecto.marcadas === 3, 'deberían salir los 3 movimientos de enero, todos marcados');
  revisar((await texto('#copiar-cuenta')) === '3 de 3 marcados', 'la cuenta de marcados debería decir "3 de 3"');
  resumen = await texto('#copiar-resumen');
  console.log('  copiar:', resumen);
  revisar(/Se crearán 2 movimientos en 1 mes/.test(resumen) && resumen.includes(`Febrero ${ANIO}`) &&
    /2\.600\.000 en total/.test(resumen) && /Se omite 1 que ya existe/.test(resumen),
    'el resumen debería anunciar 2 movimientos en febrero, el total y el omitido: ' + resumen);

  // marcar y desmarcar
  await p.locator('#copiar-lista .copiar-fila:has-text("sueldo") input').uncheck();
  await esperarBoton(COPIAR, 'Copiar 1');
  revisar((await texto('#copiar-cuenta')) === '2 de 3 marcados', 'al desmarcar uno, la cuenta debería bajar a "2 de 3"');
  await p.click('#copiar-ninguno');
  await esperarError('#copiar-resumen', COPIAR, 'Marca al menos un movimiento');
  await p.click('#copiar-todos');
  await esperarBoton(COPIAR, 'Copiar 2');

  // un rango que incluye el mes de origen: ese mes se salta
  await p.selectOption('#form-copiar [name=desdeMes]', '1');
  await p.selectOption('#form-copiar [name=hastaMes]', '4');
  await esperarBoton(COPIAR, 'Copiar 6');
  resumen = await texto('#copiar-resumen');
  revisar(/Se crearán 6 movimientos en 3 meses/.test(resumen) && resumen.includes(`de Febrero ${ANIO} a Abril ${ANIO}`) &&
    /Se omiten 3 que ya existen/.test(resumen) && resumen.includes(`Enero ${ANIO} se salta por ser el mes de origen`),
    'con enero en el rango, deberían ser 6 en 3 meses, saltando enero: ' + resumen);
  await p.uncheck('#form-copiar [name=omitir]');
  await esperarBoton(COPIAR, 'Copiar 9');
  await p.check('#form-copiar [name=omitir]');
  await esperarBoton(COPIAR, 'Copiar 6');

  // de diciembre a enero del año siguiente: cruza de año
  await p.selectOption('#form-copiar [name=desdeMes]', '12');
  await p.fill('#form-copiar [name=hastaAnio]', String(ANIO + 1));
  await p.selectOption('#form-copiar [name=hastaMes]', '1');
  await esperarBoton(COPIAR, 'Copiar 5');
  resumen = await texto('#copiar-resumen');
  revisar(/Se crearán 5 movimientos en 2 meses/.test(resumen) && resumen.includes(`de Diciembre ${ANIO} a Enero ${ANIO + 1}`),
    'de diciembre a enero deberían ser 5 en 2 meses: ' + resumen);
  await p.locator('#dlg-copiar').screenshot({ path: 'migracion/masivo_copiar.png' });

  await p.click(COPIAR);
  await p.waitForSelector('#dlg-copiar:not([open])', { state: 'attached' });
  await p.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /5 movimientos copiados/.test(t.textContent)));
  anio = await delAnio(yo, ANIO);
  const siguiente = await delAnio(yo, ANIO + 1);
  const dic = deMes(anio, 12);
  revisar(conceptos(dic) === 'arriendo,mercado,sueldo', `diciembre debería quedar con arriendo, mercado y sueldo: ${conceptos(dic)}`);
  revisar(conceptos(deMes(siguiente, 1)) === 'arriendo,mercado,sueldo' && siguiente.length === 3,
    `enero de ${ANIO + 1} debería quedar con los tres: ${conceptos(siguiente)}`);
  const copiados = [...dic.filter((m) => !m.concepto.endsWith('arriendo')), ...siguiente];
  revisar(copiados.length === 5 && copiados.every((m) => m.estado === 'PDT' && m.nota === null),
    'lo copiado debería quedar en PDT y sin nota');
  const montos = Object.fromEntries(siguiente.map((m) => [m.concepto.replace(MARCA + ' ', ''), `${m.tipo}:${m.monto}`]));
  revisar(montos.arriendo === 'gasto:800000' && montos.mercado === 'gasto:600000' && montos.sueldo === 'ingreso:2000000',
    'lo copiado debería conservar tipo y monto: ' + JSON.stringify(montos));
  revisar(JSON.stringify(deMes(anio, 1).sort((a, b) => a.id - b.id)) === eneroAntes, 'copiar cambió el mes de origen');
  revisar(anio.length === 17, `en ${ANIO} deberían quedar 17 movimientos y hay ${anio.length}`);
  revisar((await aniosDelSelector()).includes(String(ANIO + 1)), `tras copiar a ${ANIO + 1}, ese año debería aparecer en el selector`);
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
  : 'OK — repetir y copiar crean exactamente lo anunciado, sin duplicar ni dejar lotes a medias.');
process.exit(errores.length ? 1 : 0);
