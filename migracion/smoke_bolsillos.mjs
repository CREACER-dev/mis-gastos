// Prueba de «Plata por bolsillos»: llevar la cuenta de dónde sale la plata de
// cada gasto (src/bolsillos.js).
//
// Lo que más importa aquí son las dos reglas del módulo:
//   - ningún gasto pasa a OK sin decir de qué bolsillo salió la plata;
//   - a ningún bolsillo se le carga más de lo que tiene.
// Y que nada de esto lo note una cuenta que no activó la funcionalidad.
//
// Después de cada bloque se pide /api/bolsillos/revision, que lista lo que no
// cumple las reglas en toda la cuenta: tiene que salir siempre vacía. Y se
// comprueba la cuenta de fondo: lo que queda en los bolsillos es lo recibido
// menos lo pagado.
//
// Primero va contra el servidor, sin navegador (las reglas tienen que valer
// aunque alguien llame a la API a mano), y luego recorre las pantallas: el
// punto de partida, la ventana «¿De dónde salió la plata?», los pagos de un
// bolsillo, los abonos, varios a la vez y Mensajería.
//
// Como smoke_seleccion.mjs, crea sus propias cuentas de prueba con la clave de
// invitación local y las deja limpias al empezar y al terminar.
//
//   node migracion/smoke_bolsillos.mjs
//
// Solo corre contra el servidor LOCAL: nunca toca producción.
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8787';
const CLAVE = 'prueba123';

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

const post = (cuerpo) => ({ method: 'POST', body: JSON.stringify(cuerpo) });
const put = (cuerpo) => ({ method: 'PUT', body: JSON.stringify(cuerpo) });
const BORRAR = { method: 'DELETE' };

// Siempre las MISMAS cuentas: si ya existen de una corrida anterior, se entra
// en vez de crear otras, para no llenar la base local de cuentas de prueba.
async function entrar(pedir, usuario, nombre) {
  const login = await pedir('/api/login', post({ usuario, password: CLAVE }));
  if (login.estado === 200) return login;
  return pedir('/api/registro', post({ usuario, nombre, password: CLAVE, clave: 'clave-local-de-prueba' }));
}

const yo = cliente();
const otro = cliente();
const anonimo = cliente();
for (const [pedir, usuario, nombre] of [[yo, 'prueba_bolsillos', 'Prueba bolsillos'], [otro, 'prueba_bolsillos_b', 'Prueba bolsillos B']]) {
  const sesion = await entrar(pedir, usuario, nombre);
  if (sesion.estado !== 200) {
    console.log(`\n  No se pudo entrar con la cuenta de prueba (HTTP ${sesion.estado}: ${sesion.cuerpo.error || ''}).`);
    console.log('  Esta prueba necesita el servidor LOCAL con la clave de invitación de .dev.vars.\n');
    process.exit(sesion.estado === 503 ? 0 : 1);
  }
}

// ---- el calendario de la prueba: el mes en curso (donde arranca la cuenta),
// el anterior (histórico) y el siguiente ----
const HOY = (await yo('/api/sesion')).cuerpo.hoy;
const ANIO = +HOY.slice(0, 4);
const MES = +HOY.slice(5, 7);
const PERIODO = ANIO * 100 + MES;
const ANTES = MES === 1 ? { anio: ANIO - 1, mes: 12 } : { anio: ANIO, mes: MES - 1 };
const AHORA = { anio: ANIO, mes: MES };
const dosCifras = (x) => String(x).padStart(2, '0');
const diaDe = (m, d) => `${m.anio}-${dosCifras(m.mes)}-${dosCifras(d)}`;
const MANANA = new Date(Date.parse(HOY + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);

// ---- utilidades sobre la API ----
// Deja una cuenta como recién creada: sin la funcionalidad, sin movimientos,
// sin mensajería y sin franjas.
async function reiniciar(pedir) {
  await pedir('/api/modulos/bolsillos', post({ activar: false }));
  await pedir('/api/modulos/mensajeria', post({ activar: true }));
  const ids = (await pedir('/api/movimientos')).cuerpo.filter((m) => m.id).map((m) => m.id);
  for (let i = 0; i < ids.length; i += 900) await pedir('/api/movimientos/lote/eliminar', post({ ids: ids.slice(i, i + 900) }));
  for (const anio of [ANIO - 1, ANIO, ANIO + 1]) {
    for (const it of (await pedir(`/api/mensajeria?anio=${anio}`)).cuerpo) await pedir('/api/mensajeria/items/' + it.id, BORRAR);
  }
  for (const f of (await pedir('/api/franjas')).cuerpo) await pedir('/api/franjas/' + f.id, BORRAR);
}

const crear = async (pedir, m, concepto, monto, tipo = 'gasto', estado = 'PDT', extra = {}) =>
  (await pedir('/api/movimientos', post({ anio: m.anio, mes: m.mes, tipo, monto, concepto, estado, ...extra })));
const idDe = async (pedir, m, concepto, monto, tipo = 'gasto', estado = 'PDT', extra = {}) =>
  (await crear(pedir, m, concepto, monto, tipo, estado, extra)).cuerpo.id;
const abonar = (pedir, id, monto, extra = {}) =>
  pedir(`/api/movimientos/${id}/items`, post({ fecha: HOY, concepto: 'abono', monto, ...extra }));
const mens = (pedir, fecha, tipo, monto) => pedir('/api/mensajeria/items', post({ fecha, tipo, monto, concepto: 'prueba' }));
const marcar = (pedir, id, estado, extra = {}) => pedir(`/api/movimientos/${id}/estado`, put({ estado, ...extra }));
const movimientos = async (pedir = yo) => Object.fromEntries((await pedir('/api/movimientos')).cuerpo.filter((m) => m.id).map((m) => [m.id, m]));
const abonosDe = async (id, pedir = yo) => (await pedir(`/api/movimientos/${id}/items`)).cuerpo;
const editar = (pedir, m, cambios) => pedir('/api/movimientos/' + m.id, put({
  anio: m.anio, mes: m.mes, tipo: m.tipo, monto: m.monto, concepto: m.concepto, estado: m.estado, nota: m.nota, ...cambios }));

const MENS = { origen: 'mensajeria', origen_id: PERIODO };
const ing = (id) => ({ origen: 'ingreso', origen_id: id });
const de = (bolsillo, monto) => ({ ...bolsillo, monto });

// Los bolsillos de la cuenta, por clave ("mensajeria:202612", "ingreso:15")
async function bolsillos(pedir = yo) {
  const r = (await pedir('/api/bolsillos')).cuerpo;
  const mapa = Object.fromEntries((r.bolsillos || []).map((b) => [`${b.origen}:${b.origen_id}`, b]));
  return { activo: r.activo, desde: r.desde, mapa, total: (r.bolsillos || []).reduce((s, b) => s + b.disponible, 0) };
}
const disponible = async (bolsillo, pedir = yo) => {
  const b = (await bolsillos(pedir)).mapa[`${bolsillo.origen}:${bolsillo.origen_id}`];
  return b ? b.disponible : null;
};
// La cuenta entera tiene que seguir cumpliendo las reglas, y lo disponible ser lo esperado
async function cuadra(etapa, esperado, pedir = yo) {
  const rev = (await pedir('/api/bolsillos/revision')).cuerpo;
  revisar(rev.activo && rev.problemas.length === 0, `${etapa}: la revisión debería salir limpia y trae ${JSON.stringify(rev.problemas || rev)}`);
  if (esperado !== undefined) {
    const total = (await bolsillos(pedir)).total;
    revisar(Math.abs(total - esperado) < 0.5, `${etapa}: en los bolsillos deberían quedar ${esperado} y quedan ${total}`);
  }
}
// Una operación que el servidor debe rechazar sin cambiar nada
async function rechaza(promesa, codigo, caso) {
  const r = await promesa;
  revisar(r.estado === codigo, `${caso}: debería dar ${codigo} y dio ${r.estado} ${JSON.stringify(r.cuerpo).slice(0, 160)}`);
  return r;
}
const acepta = async (promesa, caso, codigo = 200) => {
  const r = await promesa;
  revisar(r.estado === codigo, `${caso}: debería dar ${codigo} y dio ${r.estado} ${JSON.stringify(r.cuerpo).slice(0, 200)}`);
  return r;
};

await reiniciar(yo);
await reiniciar(otro);

// ============ 0. una cuenta que no la activó no nota nada ============
{
  const estado = (await yo('/api/bolsillos')).cuerpo;
  revisar(estado.activo === false && estado.bolsillos.length === 0, 'sin activar, /api/bolsillos debería decir que no está activa');
  const catalogo = (await yo('/api/modulos')).cuerpo.find((m) => m.id === 'bolsillos');
  revisar(catalogo && catalogo.activo === false, 'la funcionalidad debería aparecer en el catálogo, apagada');
  await rechaza(yo('/api/modulos/bolsillos', post({ activar: true })), 400, 'activarla con el interruptor de siempre, sin punto de partida');
  const id = await idDe(yo, AHORA, 'Sin bolsillos', 50000);
  await acepta(marcar(yo, id, 'OK'), 'sin activar, marcar OK no pide bolsillo');
  const fila = (await movimientos())[id];
  revisar(fila.estado === 'OK' && fila.pagos === undefined && !fila.recibido_el, 'sin activar, la fila no debería traer pagos');
  await acepta(yo('/api/movimientos/lote', post({ movimientos: [{ ...AHORA, tipo: 'gasto', monto: 1, concepto: 'Nace en OK', estado: 'OK' }] })), 'crear en bloque', 201);
  revisar(Object.values(await movimientos()).some((m) => m.concepto === 'Nace en OK' && m.estado === 'OK'), 'sin activar, lo creado en bloque conserva su estado');
  await rechaza(yo('/api/pagos/1', put({ origen: 'ingreso', origen_id: 1 })), 404, 'mover un pago sin la funcionalidad activa');
  for (const ruta of ['/api/bolsillos', '/api/bolsillos/pagos?origen=ingreso&origen_id=1', '/api/bolsillos/revision', '/api/bolsillos/arranque']) {
    await rechaza(anonimo(ruta), 401, `${ruta} sin sesión`);
  }
  await rechaza(anonimo('/api/bolsillos/activar', post({ en_mano: 0 })), 401, 'activar sin sesión');
  await reiniciar(yo);
}
console.log('  sin activar: todo sigue como siempre');

// ============ 1. el punto de partida ============
// Lo que hay antes de activar. Mes en curso: mensajería neta 450.000, la Nómina
// recibida (1.000.000) y la Prima pendiente; ya pagados el Arriendo (300.000),
// un abono del Mercado (60.000) y dos del gasto «Excedido» (120.000, más que su
// monto). Mes anterior: cosas que deben quedar como histórico.
const ID = {};
async function sembrar() {
  await mens(yo, diaDe(AHORA, 1), 'ingreso', 500000);
  await mens(yo, diaDe(AHORA, 1), 'moto', 50000);
  await mens(yo, diaDe(ANTES, 5), 'ingreso', 300000);
  ID.nomina = await idDe(yo, AHORA, 'Nómina', 1000000, 'ingreso', 'OK');
  ID.prima = await idDe(yo, AHORA, 'Prima', 400000, 'ingreso');
  ID.arriendo = await idDe(yo, AHORA, 'Arriendo', 300000, 'gasto', 'OK');
  ID.mercado = await idDe(yo, AHORA, 'Mercado', 200000);
  ID.excedido = await idDe(yo, AHORA, 'Excedido', 100000, 'gasto', 'OK');
  ID.luz = await idDe(yo, AHORA, 'Luz', 80000);
  ID.viejoPagado = await idDe(yo, ANTES, 'Viejo pagado', 50000, 'gasto', 'OK');
  ID.viejoIntacto = await idDe(yo, ANTES, 'Viejo intacto', 20000, 'gasto', 'OK');
  ID.viejoPendiente = await idDe(yo, ANTES, 'Viejo pendiente', 70000);
  ID.viejoIngreso = await idDe(yo, ANTES, 'Viejo ingreso', 500000, 'ingreso', 'OK');
  ID.viejoConAbono = await idDe(yo, ANTES, 'Viejo con abono', 90000);
  ID.abonoMercado = (await abonar(yo, ID.mercado, 60000)).cuerpo.id;
  ID.abonoExcedido = (await abonar(yo, ID.excedido, 120000)).cuerpo.id;
  ID.abonoViejo = (await abonar(yo, ID.viejoConAbono, 30000, { fecha: diaDe(ANTES, 10) })).cuerpo.id;
}
await sembrar();
const RECIBIDO = 1450000; // mensajería 450.000 + Nómina 1.000.000
const PAGADO = 480000;    // Arriendo 300.000 + abonos 60.000 y 120.000

const arranque = (await yo('/api/bolsillos/arranque')).cuerpo;
{
  const suma = (xs) => xs.reduce((s, x) => s + x.monto, 0);
  revisar(arranque.periodo === PERIODO && arranque.hoy === HOY, `el arranque debería ser en ${PERIODO}: ${arranque.periodo}`);
  revisar(arranque.recibido.length === 2 && suma(arranque.recibido) === RECIBIDO,
    'lo recibido deberían ser mensajería del mes y la Nómina (no la Prima pendiente ni lo del mes anterior): ' + JSON.stringify(arranque.recibido));
  revisar(arranque.pagado.length === 3 && suma(arranque.pagado) === PAGADO,
    'lo ya pagado deberían ser el Arriendo y los dos abonos del mes (nada del mes anterior): ' + JSON.stringify(arranque.pagado));
  revisar(arranque.excedidos.length === 1 && arranque.excedidos[0].id === ID.excedido, 'debería avisar del gasto con más abonado que su monto');
}

// Lo ya pagado repartido entre los bolsillos; `inicial` es el saldo inicial, que aún no existe
const INICIAL = { origen: 'inicial' };
const reparto = (deArriendo, deMercado, deExcedido, extra = []) => [
  { movimiento_id: ID.arriendo, item_id: null, pagos: deArriendo },
  { movimiento_id: ID.mercado, item_id: ID.abonoMercado, pagos: deMercado },
  { movimiento_id: ID.excedido, item_id: ID.abonoExcedido, pagos: deExcedido },
  ...extra,
];
const activar = (en_mano, asignacion) => yo('/api/bolsillos/activar', post({ en_mano, asignacion }));
// Con 1.300.000 en mano: saldo inicial = 1.300.000 + 480.000 − 1.450.000 = 330.000
const BUENO = reparto([de(INICIAL, 300000)], [de(INICIAL, 30000), de(MENS, 30000)], [de(ing(ID.nomina), 120000)]);
{
  const antes = Object.keys(await movimientos()).length;
  await rechaza(activar(undefined, BUENO), 400, 'activar sin decir cuánto se tiene');
  await rechaza(activar(-5, BUENO), 400, 'activar con plata negativa');
  await rechaza(activar(1300000, BUENO.slice(0, 2)), 400, 'activar sin decir de dónde salió algo ya pagado');
  await rechaza(activar(1300000, reparto([de(INICIAL, 250000)], BUENO[1].pagos, BUENO[2].pagos)), 409, 'activar con un pago que no suma lo pagado');
  await rechaza(activar(1300000, reparto([de(INICIAL, 300000)], [de(INICIAL, 60000)], BUENO[2].pagos)), 409, 'activar cargándole al saldo inicial más de lo que tiene');
  await rechaza(activar(1300000, reparto([de(ing(999999999), 300000)], BUENO[1].pagos, BUENO[2].pagos)), 409, 'activar con un bolsillo que no existe');
  await rechaza(activar(1300000, reparto([de(ing(ID.prima), 300000)], BUENO[1].pagos, BUENO[2].pagos)), 409, 'activar pagando con un ingreso que sigue pendiente');
  await rechaza(activar(1300000, reparto([de(ing(ID.viejoIngreso), 300000)], BUENO[1].pagos, BUENO[2].pagos)), 409, 'activar pagando con un ingreso del mes anterior');
  // 900.000 en mano deja un faltante de 70.000: hay que cubrir también ese ajuste
  await rechaza(activar(900000, reparto([de(MENS, 300000)], [de(MENS, 60000)], [de(ing(ID.nomina), 120000)])), 400, 'activar con faltante sin cubrir el ajuste');
  const tras = await movimientos();
  revisar((await bolsillos()).activo === false && Object.keys(tras).length === antes && !Object.values(tras).some((m) => m.recibido_el),
    'un punto de partida rechazado no debería activar nada ni crear o tocar movimientos');
}

let r = await acepta(activar(1300000, BUENO), 'activar con un punto de partida bueno');
revisar(r.cuerpo.desde === PERIODO && r.cuerpo.saldo_inicial === 330000, 'debería arrancar este mes con 330.000 de saldo inicial: ' + JSON.stringify(r.cuerpo));
{
  const b = await bolsillos();
  const m = await movimientos();
  const saldo = Object.values(m).find((x) => x.concepto === 'Saldo inicial');
  ID.saldo = saldo && saldo.id;
  revisar(saldo && saldo.tipo === 'ingreso' && saldo.estado === 'OK' && saldo.monto === 330000 && saldo.recibido_el === HOY &&
    saldo.anio === ANIO && saldo.mes === MES, 'debería crearse el ingreso «Saldo inicial» de este mes, ya recibido: ' + JSON.stringify(saldo));
  const esperado = { [`ingreso:${ID.saldo}`]: [330000, 330000], [`mensajeria:${PERIODO}`]: [450000, 30000], [`ingreso:${ID.nomina}`]: [1000000, 120000] };
  revisar(b.activo && b.desde === PERIODO && Object.keys(b.mapa).length === 3 &&
    Object.entries(esperado).every(([k, [rec, usa]]) => b.mapa[k] && b.mapa[k].recibido === rec && b.mapa[k].usado === usa),
    'los bolsillos deberían ser el saldo, mensajería y la Nómina, con lo ya pagado descontado: ' + JSON.stringify(b.mapa));
  revisar(m[ID.excedido].monto === 120000, 'el gasto con más abonado que su monto debería quedar en lo abonado');
  revisar(m[ID.viejoIngreso].recibido_el === null && m[ID.prima].recibido_el === null, 'ni el ingreso viejo ni el pendiente deberían volverse bolsillos');
  revisar(JSON.stringify(m[ID.arriendo].pagos) === JSON.stringify([{ origen: 'ingreso', origen_id: ID.saldo, monto: 300000, fecha: HOY }]),
    'el Arriendo debería traer de dónde salió: ' + JSON.stringify(m[ID.arriendo].pagos));
  revisar(m[ID.viejoPagado].pagos.length === 0 && m[ID.luz].pagos.length === 0, 'lo pagado antes del arranque y lo pendiente no llevan pagos');
  const abonos = await abonosDe(ID.mercado);
  revisar(abonos.length === 1 && abonos[0].origen === 'ingreso' && abonos[0].origen_id === ID.saldo, 'el abono del Mercado debería decir de dónde salió: ' + JSON.stringify(abonos));
  await rechaza(activar(1300000, BUENO), 409, 'activar dos veces');
  await rechaza(yo('/api/bolsillos/arranque'), 409, 'pedir el punto de partida estando ya activa');
}
// La cuenta de fondo: lo que queda en los bolsillos es EXACTAMENTE lo que se tiene en mano
await cuadra('tras activar', 1300000);
console.log('  punto de partida: saldo inicial de 330.000 y los bolsillos suman lo que hay en mano');

// ============ 2. pagar un gasto ============
// Quedan: saldo 0, mensajería 420.000 y Nómina 880.000
ID.grande = await idDe(yo, AHORA, 'Grande', 1000000);
ID.deOtro = await idDe(otro, AHORA, 'Ingreso ajeno', 900000, 'ingreso', 'OK');
{
  const pagar = (pagos, extra = {}) => marcar(yo, ID.luz, 'OK', { pagos, ...extra });
  await rechaza(marcar(yo, ID.luz, 'OK'), 400, 'marcar OK sin decir de dónde salió la plata');
  await rechaza(pagar([]), 400, 'marcar OK con la lista de pagos vacía');
  await rechaza(pagar([de(MENS, 70000)]), 400, 'pagar menos de lo que vale');
  await rechaza(pagar([de(MENS, 90000)]), 400, 'pagar más de lo que vale');
  await rechaza(pagar([de(MENS, 40000), de(MENS, 40000)]), 400, 'el mismo bolsillo dos veces');
  await rechaza(pagar([{ origen: 'tarjeta', origen_id: 1, monto: 80000 }]), 400, 'un origen inventado');
  await rechaza(pagar([de(MENS, -80000)]), 400, 'un pago negativo');
  await rechaza(pagar([de(ing(999999999), 80000)]), 409, 'un bolsillo que no existe');
  await rechaza(pagar([de(ing(ID.prima), 80000)]), 409, 'un ingreso que sigue pendiente');
  await rechaza(pagar([de(ing(ID.viejoIngreso), 80000)]), 409, 'un ingreso recibido antes del arranque');
  await rechaza(pagar([de(ing(ID.deOtro), 80000)]), 409, 'un ingreso de otra cuenta');
  await rechaza(pagar([de(ing(ID.saldo), 80000)]), 409, 'un bolsillo que ya está en cero');
  await rechaza(pagar([de({ origen: 'mensajeria', origen_id: ANTES.anio * 100 + ANTES.mes }, 80000)]), 409, 'mensajería de antes del arranque');
  await rechaza(pagar([de(MENS, 80000)], { fecha: MANANA }), 400, 'una fecha futura');
  await rechaza(pagar([de(MENS, 80000)], { fecha: '2026-02-30' }), 400, 'una fecha que no existe');
  await rechaza(marcar(yo, ID.grande, 'OK', { pagos: [de(MENS, 1000000)] }), 409, 'un bolsillo al que no le alcanza');
  await rechaza(marcar(yo, ID.grande, 'OK', { pagos: [de(MENS, 420000), de(ing(ID.nomina), 580000 + 300001)] }), 400, 'un reparto que no suma');
  await rechaza(marcar(yo, ID.grande, 'OK', { pagos: [de(MENS, 100000), de(ing(ID.nomina), 900000)] }), 409, 'un reparto donde un bolsillo no alcanza');
  await rechaza(marcar(otro, ID.luz, 'OK'), 404, 'marcar el gasto de otra cuenta');
  let m = await movimientos();
  revisar(m[ID.luz].estado === 'PDT' && m[ID.luz].pagos.length === 0 && m[ID.grande].estado === 'PDT', 'un pago rechazado no debería cambiar el estado ni dejar pagos');
  await cuadra('tras los pagos rechazados', 1300000);

  const AYER = new Date(Date.parse(HOY + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  await acepta(pagar([de(MENS, 80000)], { fecha: AYER }), 'pagar la Luz con mensajería');
  m = await movimientos();
  revisar(m[ID.luz].estado === 'OK' && JSON.stringify(m[ID.luz].pagos) === JSON.stringify([{ ...MENS, monto: 80000, fecha: AYER }]),
    'la Luz debería quedar en OK con su pago y su fecha: ' + JSON.stringify(m[ID.luz].pagos));
  revisar((await disponible(MENS)) === 340000, 'a mensajería deberían quedarle 340.000');
  await acepta(pagar([de(MENS, 80000)]), 'marcar OK lo que ya está en OK');
  revisar((await disponible(MENS)) === 340000, 'repetir el OK no debería cobrar dos veces');
  await cuadra('tras pagar la Luz', 1220000);

  // repartido entre dos bolsillos: se lleva lo que quedaba de mensajería
  await acepta(marcar(yo, ID.grande, 'OK', { pagos: [de(MENS, 340000), de(ing(ID.nomina), 660000)] }), 'pagar repartiendo entre dos bolsillos');
  revisar((await disponible(MENS)) === 0 && (await disponible(ing(ID.nomina))) === 220000, 'tras el reparto: mensajería en 0 y Nómina en 220.000');
  revisar((await movimientos())[ID.grande].pagos.length === 2, 'el gasto repartido debería traer sus dos pagos');
  await cuadra('tras el pago repartido', 220000);

  // volver a PDT devuelve la plata a su bolsillo
  await acepta(marcar(yo, ID.luz, 'PDT'), 'devolver la Luz a PDT');
  m = await movimientos();
  revisar(m[ID.luz].estado === 'PDT' && m[ID.luz].pagos.length === 0 && (await disponible(MENS)) === 80000, 'al volver a PDT se borra el pago y la plata vuelve a mensajería');
  await cuadra('tras devolver la Luz', 300000);

  // un gasto de $ 0 no mueve plata: no necesita bolsillo
  const cero = await idDe(yo, AHORA, 'De cero', 0);
  await acepta(marcar(yo, cero, 'OK'), 'marcar OK un gasto de $ 0 sin bolsillo');

  // lo del mes anterior: pagarlo HOY sí exige bolsillo, aunque el gasto sea histórico
  await rechaza(marcar(yo, ID.viejoPendiente, 'OK'), 400, 'pagar hoy un gasto atrasado sin bolsillo');
  await acepta(marcar(yo, ID.viejoPendiente, 'OK', { pagos: [de(ing(ID.nomina), 70000)] }), 'pagar hoy un gasto atrasado con la Nómina');
  await acepta(marcar(yo, ID.viejoPagado, 'PDT'), 'devolver a PDT algo pagado antes del arranque');
  await rechaza(marcar(yo, ID.viejoPagado, 'OK'), 400, 'volver a pagar algo histórico sin bolsillo');
  await cuadra('tras pagar lo atrasado', 230000);

  // nace pagado: el alta también exige bolsillo, y si el pago no vale no queda nada creado
  const antes = Object.keys(await movimientos()).length;
  await rechaza(crear(yo, AHORA, 'Nace pagado', 30000, 'gasto', 'OK'), 400, 'crear un gasto ya pagado sin bolsillo');
  await rechaza(crear(yo, AHORA, 'Nace pagado', 30000, 'gasto', 'OK', { pagos: [de(MENS, 20000)] }), 400, 'crear un gasto ya pagado con un pago que no suma');
  await rechaza(crear(yo, AHORA, 'Nace pagado', 3000000, 'gasto', 'OK', { pagos: [de(MENS, 3000000)] }), 409, 'crear un gasto ya pagado con un bolsillo que no alcanza');
  revisar(Object.keys(await movimientos()).length === antes, 'un alta rechazada no debería dejar el gasto creado');
  r = await acepta(crear(yo, AHORA, 'Nace pagado', 30000, 'gasto', 'OK', { pagos: [de(MENS, 30000)] }), 'crear un gasto ya pagado', 201);
  m = await movimientos();
  revisar(m[r.cuerpo.id] && m[r.cuerpo.id].estado === 'OK' && m[r.cuerpo.id].pagos.length === 1, 'el gasto creado ya pagado debería quedar en OK con su pago');
  await cuadra('tras crear un gasto ya pagado', 200000);
}
console.log('  pagar: exige bolsillo, no deja sobregirar, reparte entre varios y volver a PDT devuelve la plata');

// ============ 3. dos pagos a la vez contra el mismo bolsillo ============
// Mensajería tiene 50.000 y dos gastos de 50.000 se pagan a la vez: solo puede
// entrar uno. Es lo que protegen las afirmaciones dentro de la transacción.
{
  const pares = [];
  for (let i = 0; i < 6; i++) pares.push([await idDe(yo, AHORA, `Carrera ${i}a`, 50000), await idDe(yo, AHORA, `Carrera ${i}b`, 50000)]);
  let porAfirmacion = 0;
  for (const [a, b] of pares) {
    const antes = await disponible(MENS);
    revisar(antes === 50000, `antes de la carrera mensajería debería tener 50.000 y tiene ${antes}`);
    const [ra, rb] = await Promise.all([a, b].map((id) => marcar(yo, id, 'OK', { pagos: [de(MENS, 50000)] })));
    const entraron = [ra, rb].filter((x) => x.estado === 200).length;
    revisar(entraron === 1 && [ra, rb].some((x) => x.estado === 409), `de dos pagos a la vez debería entrar exactamente uno: ${ra.estado} y ${rb.estado}`);
    if ([ra, rb].some((x) => x.estado === 409 && /cambiaron mientras tanto/.test(x.cuerpo.error || ''))) porAfirmacion++;
    revisar((await disponible(MENS)) === 0, 'tras la carrera mensajería debería quedar en 0, no en negativo');
    await cuadra('tras dos pagos a la vez');
    for (const id of [a, b]) await marcar(yo, id, 'PDT'); // se devuelve para la siguiente vuelta
  }
  console.log(`  dos pagos a la vez: entra solo uno (${porAfirmacion} de ${pares.length} veces lo frenó la afirmación dentro de la transacción)`);
  await yo('/api/movimientos/lote/eliminar', post({ ids: pares.flat() }));
  await cuadra('tras limpiar la carrera', 200000);
}

// ============ 4. ingresos: un bolsillo con pagos no se puede retirar ============
{
  // Recibir la Prima la vuelve bolsillo; devolverla sin usar, deja de serlo
  await acepta(marcar(yo, ID.prima, 'OK'), 'recibir la Prima');
  let b = await bolsillos();
  revisar(b.mapa[`ingreso:${ID.prima}`] && b.mapa[`ingreso:${ID.prima}`].disponible === 400000 && (await movimientos())[ID.prima].recibido_el === HOY,
    'la Prima recibida debería ser un bolsillo de 400.000, con fecha de hoy');
  await cuadra('tras recibir la Prima', 600000);
  await acepta(marcar(yo, ID.prima, 'PDT'), 'devolver a PDT la Prima sin usar');
  revisar(!(await bolsillos()).mapa[`ingreso:${ID.prima}`] && (await movimientos())[ID.prima].recibido_el === null, 'la Prima devuelta ya no debería ser bolsillo');
  await rechaza(marcar(yo, ID.prima, 'OK', { fecha: MANANA }), 400, 'recibir un ingreso con fecha futura');
  await acepta(marcar(yo, ID.prima, 'OK', { fecha: diaDe(AHORA, 1) }), 'recibir la Prima con otra fecha');
  revisar((await movimientos())[ID.prima].recibido_el === diaDe(AHORA, 1), 'debería guardarse la fecha en que se recibió');

  // La Nómina ya pagó cosas: ni PDT, ni eliminar, ni bajarla de lo usado
  const nomina = (await movimientos())[ID.nomina];
  const usado = (await bolsillos()).mapa[`ingreso:${ID.nomina}`].usado;
  r = await rechaza(marcar(yo, ID.nomina, 'PDT'), 409, 'devolver a PDT un ingreso con pagos');
  revisar(r.cuerpo.con_pagos === true && /ya pagaste/.test(r.cuerpo.error), 'el rechazo debería explicar que con esa plata ya se pagó: ' + r.cuerpo.error);
  await rechaza(yo('/api/movimientos/' + ID.nomina, BORRAR), 409, 'eliminar un ingreso con pagos');
  await rechaza(yo('/api/movimientos/lote/eliminar', post({ ids: [ID.nomina, ID.luz] })), 409, 'eliminar varios con un ingreso con pagos entre ellos');
  await rechaza(editar(yo, nomina, { monto: usado - 1 }), 409, 'bajar un ingreso por debajo de lo usado');
  await rechaza(editar(yo, nomina, { tipo: 'gasto' }), 409, 'cambiarle el tipo a un ingreso recibido');
  await rechaza(editar(yo, nomina, { estado: 'PDT' }), 400, 'cambiar el estado desde la edición general');
  let m = await movimientos();
  revisar(m[ID.nomina].estado === 'OK' && m[ID.nomina].monto === 1000000 && m[ID.luz], 'los rechazos no deberían tocar la Nómina ni borrar nada');
  await acepta(editar(yo, nomina, { monto: usado }), 'bajar un ingreso justo hasta lo usado');
  revisar((await disponible(ing(ID.nomina))) === 0, 'la Nómina bajada a lo usado debería quedar en 0 disponible');
  await acepta(editar(yo, { ...nomina, monto: usado }, { monto: 1000000, concepto: 'Nómina', nota: 'con nota' }), 'volver a subir la Nómina');

  // crear un ingreso ya recibido lo deja como bolsillo desde el principio
  r = await acepta(crear(yo, AHORA, 'Venta', 150000, 'ingreso', 'OK'), 'crear un ingreso ya recibido', 201);
  ID.venta = r.cuerpo.id;
  revisar((await disponible(ing(ID.venta))) === 150000, 'el ingreso creado en OK debería ser bolsillo');
  await acepta(yo('/api/movimientos/' + ID.venta, BORRAR), 'eliminar un ingreso recibido que no se ha usado');
  await cuadra('tras los ingresos', 600000);
}
console.log('  ingresos: recibir crea el bolsillo, y con pagos no vuelve a PDT, no se elimina ni baja de lo usado');

// ============ 5. cambiar el monto de un gasto ya pagado ============
{
  let m = await movimientos();
  // El Arriendo (300.000) salió del saldo inicial, que quedó en 0
  await rechaza(editar(yo, m[ID.arriendo], { monto: 350000 }), 409, 'subir un gasto pagado cuando su bolsillo no alcanza');
  await acepta(editar(yo, m[ID.arriendo], { monto: 250000 }), 'bajar un gasto pagado');
  m = await movimientos();
  revisar(m[ID.arriendo].monto === 250000 && m[ID.arriendo].pagos[0].monto === 250000 && (await disponible(ing(ID.saldo))) === 50000,
    'al bajarlo, su pago baja igual y la diferencia vuelve al bolsillo');
  await acepta(editar(yo, m[ID.arriendo], { monto: 300000 }), 'subirlo cuando el bolsillo sí alcanza');
  m = await movimientos();
  revisar(m[ID.arriendo].pagos[0].monto === 300000 && (await disponible(ing(ID.saldo))) === 0, 'al subirlo, la diferencia sale del mismo bolsillo');

  // «Grande» se pagó con mensajería (340.000) y Nómina (660.000): al bajarlo se devuelve primero lo último
  await acepta(editar(yo, m[ID.grande], { monto: 300000 }), 'bajar un gasto pagado con dos bolsillos');
  m = await movimientos();
  revisar(JSON.stringify(m[ID.grande].pagos.map((p) => [p.origen, p.monto])) === JSON.stringify([['mensajeria', 300000]]),
    'debería devolver primero el último pago y luego parte del anterior: ' + JSON.stringify(m[ID.grande].pagos));
  await rechaza(editar(yo, m[ID.grande], { tipo: 'ingreso' }), 409, 'cambiarle el tipo a un gasto pagado');
  await rechaza(editar(yo, m[ID.grande], { estado: 'PDT' }), 400, 'cambiar el estado de un gasto desde la edición general');
  // cambiar concepto, nota o mes no mueve plata
  await acepta(editar(yo, m[ID.grande], { concepto: 'Grande (editado)', nota: 'n' }), 'cambiar concepto y nota de un gasto pagado');

  // lo pagado ANTES del arranque es histórico: se edita libremente...
  await acepta(editar(yo, m[ID.viejoIntacto], { monto: 25000, concepto: 'Viejo intacto (editado)' }), 'editar algo pagado antes del arranque');
  // ...pero no puede aparecer como pagado en un mes que sí lleva la cuenta
  await rechaza(editar(yo, { ...m[ID.viejoIntacto], monto: 25000 }, AHORA), 409, 'pasar al mes en curso algo pagado antes del arranque');
  m = await movimientos();
  revisar(m[ID.viejoIntacto].monto === 25000 && m[ID.viejoIntacto].mes === ANTES.mes && m[ID.viejoIntacto].pagos.length === 0,
    'lo histórico cambia de monto sin pagos y no se deja pasar al mes en curso');
  // un gasto atrasado que se paga hoy sí descuenta del bolsillo
  const viejo = await idDe(yo, ANTES, 'Viejo libre', 10000);
  await acepta(marcar(yo, viejo, 'OK', { pagos: [de(ing(ID.prima), 10000)] }), 'pagar el viejo libre');
  // Quedan: saldo 0, mensajería 90.000, Nómina 810.000 y Prima 390.000
  await cuadra('tras cambiar montos', 1290000);
}
console.log('  monto de un gasto pagado: sube solo si alcanza, y al bajar devuelve la diferencia');

// ============ 6. abonos ============
{
  const antes = (await bolsillos()).total;
  // El Mercado (200.000, en PDT) tiene un abono de 60.000 del punto de partida
  await rechaza(abonar(yo, ID.mercado, 40000), 400, 'abonar sin decir de dónde sale la plata');
  await rechaza(abonar(yo, ID.mercado, 40000, ing(999999999)), 409, 'abonar desde un bolsillo que no existe');
  await rechaza(abonar(yo, ID.mercado, 40000, ing(ID.saldo)), 409, 'abonar desde un bolsillo en cero');
  await rechaza(abonar(yo, ID.mercado, 40000, { ...ing(ID.prima), fecha: MANANA }), 400, 'abonar con fecha futura');
  await rechaza(abonar(yo, ID.mercado, 5000000, ing(ID.prima)), 409, 'abonar más de lo que tiene el bolsillo');
  revisar((await abonosDe(ID.mercado)).length === 1, 'un abono rechazado no debería quedar creado');

  r = await acepta(abonar(yo, ID.mercado, 40000, ing(ID.prima)), 'abonar con la Prima', 201);
  const abono = r.cuerpo.id;
  let abonos = await abonosDe(ID.mercado);
  revisar(abonos.length === 2 && abonos.find((a) => a.id === abono).origen_id === ID.prima, 'el abono nuevo debería decir de qué bolsillo salió');
  await cuadra('tras abonar', antes - 40000);

  const cambiarAbono = (id, cuerpo) => yo('/api/movimientos/items/' + id, put({ fecha: HOY, concepto: 'abono', ...cuerpo }));
  await acepta(cambiarAbono(abono, { monto: 50000 }), 'subir un abono sin decir bolsillo: sigue saliendo del mismo');
  await cuadra('tras subir el abono', antes - 50000);
  await rechaza(cambiarAbono(abono, { monto: 9000000 }), 409, 'subir un abono más allá de su bolsillo');
  await acepta(cambiarAbono(abono, { monto: 50000, ...ing(ID.nomina) }), 'pasar un abono a otro bolsillo');
  abonos = await abonosDe(ID.mercado);
  revisar(abonos.find((a) => a.id === abono).origen_id === ID.nomina && abonos.find((a) => a.id === abono).monto === 50000, 'el abono debería salir ahora de la Nómina');
  await rechaza(cambiarAbono(abono, { monto: 50000, ...ing(ID.saldo) }), 409, 'pasar un abono a un bolsillo en cero');
  await cuadra('tras mover el abono', antes - 50000);
  await acepta(yo('/api/movimientos/items/' + abono, BORRAR), 'quitar un abono');
  await cuadra('tras quitar el abono', antes);
  const cero = await acepta(abonar(yo, ID.mercado, 0), 'un abono de $ 0 no necesita bolsillo', 201);
  await yo('/api/movimientos/items/' + cero.cuerpo.id, BORRAR);

  // Marcar OK un gasto por partes: o se paga el resto, o se cierra en lo que lleva
  await rechaza(marcar(yo, ID.mercado, 'OK'), 400, 'marcar OK un gasto con abonos que no completan, sin pagar el resto');
  await acepta(marcar(yo, ID.mercado, 'OK', { cerrar: true }), 'cerrar el Mercado en lo pagado');
  let m = await movimientos();
  revisar(m[ID.mercado].estado === 'OK' && m[ID.mercado].monto === 60000 && m[ID.mercado].pagos.length === 0, 'cerrado en lo pagado: queda en 60.000, sin pagos directos');
  // en OK sus abonos quedan congelados
  await rechaza(abonar(yo, ID.mercado, 1000, ing(ID.prima)), 409, 'abonar a un gasto en OK');
  await rechaza(cambiarAbono(ID.abonoMercado, { monto: 1000 }), 409, 'editar un abono de un gasto en OK');
  await rechaza(yo('/api/movimientos/items/' + ID.abonoMercado, BORRAR), 409, 'quitar un abono de un gasto en OK');
  await rechaza(editar(yo, m[ID.mercado], { monto: 90000 }), 409, 'subirle el monto a un gasto pagado solo con abonos');
  await acepta(marcar(yo, ID.mercado, 'PDT'), 'devolver el Mercado a PDT');
  await acepta(marcar(yo, ID.mercado, 'OK'), 'marcar OK un gasto ya cubierto por sus abonos, sin bolsillo');
  await acepta(marcar(yo, ID.mercado, 'PDT'), 'devolverlo de nuevo');
  m = await movimientos();
  await acepta(editar(yo, m[ID.mercado], { monto: 100000 }), 'subirle el presupuesto estando en PDT');
  await acepta(marcar(yo, ID.mercado, 'OK', { pagos: [de(ing(ID.prima), 40000)] }), 'pagar el resto de un gasto con abonos');
  m = await movimientos();
  revisar(m[ID.mercado].estado === 'OK' && m[ID.mercado].pagos.length === 1 && m[ID.mercado].pagos[0].monto === 40000, 'el resto debería quedar como un pago directo de 40.000');
  await rechaza(editar(yo, m[ID.mercado], { monto: 50000 }), 409, 'bajar un gasto por debajo de lo abonado');
  await cuadra('tras pagar el resto del Mercado', antes - 40000);

  // más abonado que el monto: solo se puede cerrar en lo pagado
  const tope = await idDe(yo, AHORA, 'Tope', 50000);
  await abonar(yo, tope, 30000, ing(ID.prima));
  await abonar(yo, tope, 30000, ing(ID.prima));
  r = await rechaza(marcar(yo, tope, 'OK'), 409, 'marcar OK un gasto con más abonado que su monto');
  revisar(r.cuerpo.excedido === true, 'el rechazo debería decir que está excedido');
  await rechaza(marcar(yo, tope, 'OK', { pagos: [de(ing(ID.prima), 10000)] }), 409, 'pagarle más a un gasto ya excedido');
  await acepta(marcar(yo, tope, 'OK', { cerrar: true }), 'cerrar en lo pagado un gasto excedido');
  revisar((await movimientos())[tope].monto === 60000, 'el excedido cerrado debería quedar en lo abonado');
  await rechaza(marcar(yo, ID.luz, 'OK', { cerrar: true }), 400, 'cerrar en lo pagado un gasto sin abonos');

  // un abono de antes del arranque (mes anterior, sin pago) se edita como siempre
  await acepta(cambiarAbono(ID.abonoViejo, { monto: 35000, fecha: diaDe(ANTES, 10) }), 'editar un abono histórico');
  revisar((await abonosDe(ID.viejoConAbono))[0].monto === 35000 && !(await abonosDe(ID.viejoConAbono))[0].origen, 'el abono histórico cambia sin que le aparezca bolsillo');
  await rechaza(marcar(yo, ID.viejoConAbono, 'OK'), 400, 'pagar hoy el resto de un gasto histórico sin bolsillo');
  await acepta(marcar(yo, ID.viejoConAbono, 'OK', { pagos: [de(ing(ID.prima), 55000)] }), 'pagar hoy el resto de un gasto histórico');
  // un abono NUEVO en un gasto histórico sí exige bolsillo
  await rechaza(abonar(yo, ID.viejoPagado, 5000), 400, 'abonar hoy a un gasto histórico sin bolsillo');
  await rechaza(abonar(otro, ID.mercado, 1000, ing(ID.prima)), 404, 'abonar al gasto de otra cuenta');
  await cuadra('tras los abonos', antes - 40000 - 60000 - 55000);
}
console.log('  abonos: cada uno sale de un bolsillo, se congelan en OK y el gasto cierra pagando el resto o en lo que lleva');

// ============ 7. mover un pago a otro bolsillo ============
{
  const antes = (await bolsillos()).total;
  const lista = (await yo(`/api/bolsillos/pagos?origen=ingreso&origen_id=${ID.prima}`)).cuerpo;
  revisar(Array.isArray(lista) && lista.length >= 3 && lista.every((p) => p.concepto && p.monto > 0 && p.fecha),
    'la lista de pagos de la Prima debería traer concepto, monto y fecha: ' + JSON.stringify(lista).slice(0, 200));
  const pago = lista.find((p) => p.monto === 55000);
  await rechaza(yo('/api/pagos/' + pago.id, put(ing(ID.saldo))), 409, 'mover un pago a un bolsillo en cero');
  await rechaza(yo('/api/pagos/' + pago.id, put({ origen: 'nada', origen_id: 1 })), 400, 'mover un pago a algo que no es un bolsillo');
  await rechaza(otro('/api/pagos/' + pago.id, put(ing(ID.deOtro))), 404, 'mover el pago de otra cuenta');
  await rechaza(yo('/api/pagos/999999999', put(ing(ID.nomina))), 404, 'mover un pago que no existe');
  const nominaAntes = await disponible(ing(ID.nomina));
  await acepta(yo('/api/pagos/' + pago.id, put(ing(ID.nomina))), 'mover un pago a la Nómina');
  revisar((await disponible(ing(ID.nomina))) === nominaAntes - 55000, 'la Nómina debería tener 55.000 menos tras recibir el pago');
  revisar((await yo(`/api/bolsillos/pagos?origen=ingreso&origen_id=${ID.prima}`)).cuerpo.length === lista.length - 1, 'el pago ya no debería figurar en la Prima');
  await cuadra('tras mover un pago', antes);
}
console.log('  mover un pago: solo a un bolsillo propio al que le alcance');

// ============ 8. varios a la vez ============
{
  const antes = (await bolsillos()).total;
  const lote = (ids, cambios, extra = {}) => yo('/api/movimientos/lote/editar', post({ ids, cambios, ...extra }));
  // lo que se crea en bloque nace en PDT, aunque pida OK
  r = await acepta(yo('/api/movimientos/lote', post({ movimientos: [
    { ...AHORA, tipo: 'gasto', monto: 100000, concepto: 'Lote A', estado: 'OK' },
    { ...AHORA, tipo: 'gasto', monto: 50000, concepto: 'Lote B', estado: 'OK' },
    { ...AHORA, tipo: 'gasto', monto: 0, concepto: 'Lote C' },
    { ...AHORA, tipo: 'ingreso', monto: 200000, concepto: 'Lote D', estado: 'OK' },
    { ...AHORA, tipo: 'gasto', monto: 10000, concepto: 'Lote E' },
  ] })), 'crear varios', 201);
  const [a, b, c, d, e] = r.cuerpo.ids;
  let m = await movimientos();
  revisar([a, b, c, d, e].every((id) => m[id].estado === 'PDT' && !m[id].recibido_el), 'lo creado en bloque debería nacer en PDT');
  await abonar(yo, b, 20000, ing(ID.nomina));       // a B le faltan 30.000
  await abonar(yo, e, 15000, ing(ID.nomina));       // E queda excedido
  const tras = antes - 35000;

  await rechaza(lote([a, b, c, d, e], { estado: 'OK' }, { pago: ing(ID.nomina) }), 409, 'marcar varios con uno excedido entre ellos');
  await rechaza(lote([a, b, c, d], { estado: 'OK' }), 400, 'marcar varios gastos sin bolsillo');
  await rechaza(lote([a, b, c, d], { estado: 'OK' }, { pago: ing(ID.saldo) }), 409, 'marcar varios con un bolsillo que no alcanza para la suma');
  await rechaza(lote([a, b, c, d], { estado: 'OK' }, { pago: ing(ID.nomina), fecha: MANANA }), 400, 'marcar varios con fecha futura');
  await rechaza(lote([a, b], { estado: 'OK', monto: 5 }, { pago: ing(ID.nomina) }), 400, 'estado y monto a la vez');
  m = await movimientos();
  revisar([a, b, c, d].every((id) => m[id].estado === 'PDT'), 'un marcado rechazado no debería cambiar ninguno');
  await cuadra('tras los marcados rechazados', tras);

  r = await acepta(lote([a, b, c, d], { estado: 'OK' }, { pago: ing(ID.nomina) }), 'marcar varios con un solo bolsillo');
  m = await movimientos();
  revisar(r.cuerpo.cambiados === 4 && [a, b, c, d].every((id) => m[id].estado === 'OK') && m[a].pagos[0].monto === 100000 &&
    m[b].pagos[0].monto === 30000 && m[c].pagos.length === 0 && m[d].recibido_el === HOY,
    'A paga 100.000, B solo los 30.000 que le faltaban, C nada, y el ingreso D queda recibido: ' + JSON.stringify(r.cuerpo));
  await cuadra('tras marcar varios', tras - 130000 + 200000);

  // con el ingreso D se paga algo: ya no puede volver a PDT ni en bloque
  const conD = await idDe(yo, AHORA, 'Pagado con D', 40000);
  await marcar(yo, conD, 'OK', { pagos: [de(ing(d), 40000)] });
  await rechaza(lote([a, d], { estado: 'PDT' }), 409, 'devolver a PDT varios con un ingreso con pagos');
  revisar((await movimientos())[a].estado === 'OK', 'el rechazo no debería devolver a PDT ni el gasto que sí podía');
  await rechaza(lote([a, b], { monto: 7 }), 409, 'cambiar el monto de varios ya pagados');
  await rechaza(lote([d], { monto: 39000 }), 409, 'bajar en bloque un ingreso por debajo de lo usado');
  await acepta(lote([d, e], { monto: 60000 }), 'cambiar el monto de un ingreso por encima de lo usado y de un gasto en PDT');
  await acepta(lote([a, b], { concepto: 'Lote renombrado' }), 'cambiar solo el concepto');
  r = await acepta(lote([a, b, c], { estado: 'PDT' }), 'devolver varios gastos a PDT');
  m = await movimientos();
  revisar(r.cuerpo.cambiados === 3 && [a, b, c].every((id) => m[id].estado === 'PDT' && m[id].pagos.length === 0) && (await abonosDe(b)).length === 1,
    'al devolverlos se borran sus pagos directos, pero el abono de B se queda');
  await cuadra('tras devolver varios', tras + 60000 - 40000);

  // eliminar varios devuelve la plata, y deshacer la vuelve a cobrar
  await marcar(yo, a, 'OK', { pagos: [de(ing(ID.nomina), 100000)] });
  const baja = (await acepta(yo('/api/movimientos/lote/eliminar', post({ ids: [a, b] })), 'eliminar dos gastos con pagos')).cuerpo;
  revisar(baja.eliminados === 2 && baja.pagos.length === 2 && baja.items.length === 1, 'la baja debería devolver los dos pagos (uno directo y el del abono): ' + JSON.stringify(baja.pagos));
  await cuadra('tras eliminar dos pagados', tras + 60000 - 40000 + 20000);
  const restaurar = (cuerpo) => yo('/api/movimientos/lote/restaurar', post(cuerpo));
  await rechaza(restaurar({ ...baja, pagos: baja.pagos.map((p, i) => (i ? p : { ...p, monto: 1 })) }), 400, 'deshacer con un pago alterado');
  await rechaza(restaurar({ ...baja, pagos: [] }), 400, 'deshacer sin sus pagos');
  await rechaza(otro('/api/movimientos/lote/restaurar', post(baja)), 400, 'que otra cuenta deshaga mi baja');
  await acepta(restaurar(baja), 'deshacer la baja');
  m = await movimientos();
  revisar(m[a] && m[a].estado === 'OK' && m[a].pagos.length === 1 && (await abonosDe(b))[0].origen_id === ID.nomina, 'al deshacer vuelven los gastos con sus pagos');
  await rechaza(restaurar(baja), 409, 'deshacer dos veces');
  await cuadra('tras deshacer la baja', tras + 60000 - 40000 - 100000);

  // si la plata de un pago borrado ya se usó en otra cosa, no se puede deshacer
  const chico = await idDe(yo, AHORA, 'Chico', 100000, 'ingreso', 'OK');
  const g = await idDe(yo, AHORA, 'Con el chico', 100000);
  await marcar(yo, g, 'OK', { pagos: [de(ing(chico), 100000)] });
  const bajaG = (await yo('/api/movimientos/lote/eliminar', post({ ids: [g] }))).cuerpo;
  const h = await idDe(yo, AHORA, 'Se la gastó', 100000);
  await marcar(yo, h, 'OK', { pagos: [de(ing(chico), 100000)] });
  r = await rechaza(restaurar(bajaG), 409, 'deshacer cuando la plata ya se usó en otra cosa');
  revisar(/ya se usó/.test(r.cuerpo.error || ''), 'el rechazo debería explicar por qué: ' + r.cuerpo.error);
  revisar(!(await movimientos())[g], 'un deshacer rechazado no debería restaurar nada');
  // eliminar de a uno también devuelve la plata
  await acepta(yo('/api/movimientos/' + h, BORRAR), 'eliminar un gasto pagado');
  revisar((await disponible(ing(chico))) === 100000, 'al eliminar el gasto, su plata vuelve al bolsillo');
  await acepta(restaurar(bajaG), 'deshacer ahora que la plata volvió');
  await cuadra('tras los deshacer', tras + 60000 - 40000 - 100000);
}
console.log('  varios a la vez: nacen en PDT, se pagan con un solo bolsillo y eliminar se deshace con sus pagos');

// ============ 9. mensajería puede quedar en rojo por sus propios registros ============
{
  await marcar(yo, ID.luz, 'OK', { pagos: [de(MENS, 20000), de(ing(ID.prima), 60000)] });
  const antes = await disponible(MENS);
  // tanquear sin haber producido: no se impide, pero el bolsillo queda en rojo
  const gasolina = await acepta(mens(yo, diaDe(AHORA, 2), 'moto', antes + 25000), 'registrar un gasto de mensajería mayor que lo disponible', 201);
  revisar((await disponible(MENS)) === -25000, 'mensajería debería quedar en −25.000');
  let rev = (await yo('/api/bolsillos/revision')).cuerpo;
  revisar(rev.problemas.length === 0 && rev.avisos.some((a) => a.tipo === 'mensajeria-en-rojo'), 'mensajería en rojo es un aviso, no un problema: ' + JSON.stringify(rev));
  const p = await idDe(yo, AHORA, 'Con mensajería en rojo', 1000);
  await rechaza(marcar(yo, p, 'OK', { pagos: [de(MENS, 1000)] }), 409, 'pagar con mensajería en rojo');
  await rechaza(abonar(yo, p, 500, MENS), 409, 'abonar con mensajería en rojo');
  // volver a PDT y eliminar siguen funcionando aunque esté en rojo
  await acepta(marcar(yo, ID.luz, 'PDT'), 'devolver a PDT algo pagado con mensajería en rojo');
  await acepta(mens(yo, diaDe(AHORA, 2), 'ingreso', 100000), 'registrar el ingreso del día', 201);
  revisar((await disponible(MENS)) === 95000, 'con el ingreso del día mensajería se recupera');
  await acepta(marcar(yo, p, 'OK', { pagos: [de(MENS, 1000)] }), 'pagar con mensajería ya recuperada');
  // borrar todos los registros del mes no hace desaparecer el bolsillo: queda en rojo con sus pagos
  const items = (await yo(`/api/mensajeria?anio=${ANIO}&mes=${MES}`)).cuerpo;
  for (const it of items) await yo('/api/mensajeria/items/' + it.id, BORRAR);
  const b = (await bolsillos()).mapa[`mensajeria:${PERIODO}`];
  revisar(b && b.recibido === 0 && b.disponible < 0, 'sin registros, mensajería debería seguir como bolsillo, en rojo: ' + JSON.stringify(b));
  await rechaza(yo('/api/modulos/mensajeria', post({ activar: false })), 409, 'desactivar Mensajería con pagos hechos con su plata');
  // vuelven los registros, menos aquella gasolina
  for (const it of items) if (it.id !== gasolina.cuerpo.id) await mens(yo, it.fecha, it.tipo, it.monto);
  revisar((await disponible(MENS)) === 550000 - 361000, 'con sus registros de vuelta, mensajería debería tener lo recibido menos lo pagado con ella');
  await cuadra('tras mensajería en rojo');
}
console.log('  mensajería: sus registros nunca se impiden; en rojo no paga nada y se recupera sola');

// ============ 10. cada cuenta ve y toca solo lo suyo ============
{
  // La otra cuenta tiene un ingreso de 900.000 ya recibido este mes y nada pagado:
  // con 900.000 en mano arranca sin saldo ni ajuste, y su único bolsillo es ese ingreso
  await rechaza(otro('/api/bolsillos/activar', post({ en_mano: 0, asignacion: [] })), 400, 'activar diciendo que no se tiene nada, sin cubrir el faltante');
  r = await acepta(otro('/api/bolsillos/activar', post({ en_mano: 900000, asignacion: [] })), 'activar la otra cuenta');
  const suyo = await bolsillos(otro);
  revisar(r.cuerpo.saldo_inicial === 0 && suyo.activo && Object.keys(suyo.mapa).join() === `ingreso:${ID.deOtro}`,
    'la otra cuenta debería ver solo su propio bolsillo: ' + JSON.stringify(suyo.mapa));
  const gasto = await idDe(otro, AHORA, 'Gasto ajeno', 1000);
  await rechaza(marcar(otro, gasto, 'OK', { pagos: [de(ing(ID.nomina), 1000)] }), 409, 'pagar con el ingreso de otra cuenta');
  await rechaza(marcar(otro, gasto, 'OK', { pagos: [de(MENS, 1000)] }), 409, 'pagar con la mensajería de otra cuenta');
  revisar((await otro(`/api/bolsillos/pagos?origen=ingreso&origen_id=${ID.nomina}`)).cuerpo.length === 0, 'otra cuenta no debería ver mis pagos');
  await cuadra('la otra cuenta', 900000, otro);
  await cuadra('mi cuenta tras los intentos ajenos');
}
console.log('  aislamiento: cada cuenta ve y paga solo con lo suyo');

// ============ 11. desactivar, y volver a partir con un faltante ============
{
  await acepta(yo('/api/modulos/bolsillos', post({ activar: false })), 'desactivar');
  const m = await movimientos();
  revisar((await bolsillos()).activo === false && Object.values(m).every((x) => x.pagos === undefined && !x.recibido_el),
    'al desactivar no deberían quedar bolsillos, pagos ni fechas de recibido');
  revisar(m[ID.nomina] && m[ID.arriendo] && m[ID.saldo], 'desactivar no debería borrar ningún movimiento');
  const libre = await idDe(yo, AHORA, 'Ya sin bolsillos', 1000);
  await acepta(marcar(yo, libre, 'OK'), 'sin la funcionalidad, marcar OK vuelve a no pedir bolsillo');

  // Otra vez desde cero, ahora con MENOS plata en mano de la que dicen los registros
  await reiniciar(yo);
  await sembrar();
  // 900.000 + 480.000 − 1.450.000 = −70.000: falta plata, se crea un gasto de ajuste que también hay que cubrir
  const conAjuste = reparto([de(MENS, 300000)], [de(MENS, 60000)], [de(ing(ID.nomina), 120000)],
    [{ movimiento_id: 'ajuste', item_id: null, pagos: [de(MENS, 70000)] }]);
  await rechaza(activar(900000, reparto([de(INICIAL, 300000)], [de(MENS, 60000)], [de(ing(ID.nomina), 120000)], conAjuste.slice(3))), 409,
    'usar un saldo inicial que no existe (hay faltante)');
  r = await acepta(activar(900000, conAjuste), 'activar con faltante');
  revisar(r.cuerpo.saldo_inicial === -70000, 'debería informar el faltante de 70.000');
  const tras = await movimientos();
  const ajuste = Object.values(tras).find((x) => /^Ajuste inicial/.test(x.concepto));
  revisar(ajuste && ajuste.tipo === 'gasto' && ajuste.estado === 'OK' && ajuste.monto === 70000 && ajuste.pagos.length === 1 &&
    !Object.values(tras).some((x) => x.concepto === 'Saldo inicial'), 'con faltante se crea el gasto de ajuste, pagado, y no un saldo inicial');
  await cuadra('tras activar con faltante', 900000);

  // y exacto: ni saldo ni ajuste
  await reiniciar(yo);
  await sembrar();
  r = await acepta(activar(RECIBIDO - PAGADO, reparto([de(MENS, 300000)], [de(MENS, 60000)], [de(ing(ID.nomina), 120000)])), 'activar cuando todo coincide');
  revisar(r.cuerpo.saldo_inicial === 0 && !Object.values(await movimientos()).some((x) => /Saldo inicial|Ajuste inicial/.test(x.concepto)),
    'cuando coincide no se crea ni saldo ni ajuste');
  await cuadra('tras activar exacto', RECIBIDO - PAGADO);
}
console.log('  desactivar borra los pagos y no los movimientos; con faltante se arranca con un gasto de ajuste');

// ============ 12. las pantallas ============
// Mes en curso: mensajería neta 450.000, la Nómina recibida (1.000.000) y la
// Prima pendiente; ya pagados el Arriendo (300.000) y un abono del Mercado
// (60.000). En «¿Dónde tengo la plata?» hay 1.300.000, así que el saldo
// inicial sale en 1.300.000 + 360.000 − 1.450.000 = 210.000.
await reiniciar(yo);
await reiniciar(otro);
const P = {};
await mens(yo, diaDe(AHORA, 1), 'ingreso', 500000);
await mens(yo, diaDe(AHORA, 1), 'moto', 50000);
P.nomina = await idDe(yo, AHORA, 'Nómina', 1000000, 'ingreso', 'OK');
P.prima = await idDe(yo, AHORA, 'Prima', 400000, 'ingreso');
P.arriendo = await idDe(yo, AHORA, 'Arriendo', 300000, 'gasto', 'OK');
P.luz = await idDe(yo, AHORA, 'Luz', 80000);
P.grande = await idDe(yo, AHORA, 'Grande', 1200000);
P.mercado = await idDe(yo, AHORA, 'Mercado', 200000);
P.agua = await idDe(yo, AHORA, 'Agua', 30000);
P.imposible = await idDe(yo, AHORA, 'Imposible', 5000000);
await abonar(yo, P.mercado, 60000);
for (const [nombre, monto] of [['Efectivo', 700000], ['Nequi', 600000]]) await yo('/api/franjas', post({ nombre, monto }));

const MES_TXT = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre',
  'Noviembre', 'Diciembre'][MES - 1];

async function probarPantallas(p) {
  const texto = (sel) => p.evaluate((s) => (document.querySelector(s)?.innerText || '').replace(/\s+/g, ' ').trim(), sel);
  const fila = (concepto) => p.locator('#mov-cards .mov-item', { has: p.locator('.m-concepto-txt', { hasText: new RegExp(`^(🛵 )?${concepto}`) }) });
  const chip = (concepto) => fila(concepto).locator('.chip-accion');
  const sub = async (concepto, clase) => ((await fila(concepto).locator(clase).count())
    ? (await fila(concepto).locator(clase).innerText()).replace(/\s+/g, ' ').trim() : '');
  const opcion = (nombre) => p.locator('#pago-opciones .pago-opcion', { hasText: nombre });
  // los montos llevan un espacio duro tras el signo: se deja como espacio normal para comparar
  const textoDe = async (localizador) => (await localizador.innerText()).replace(/\s+/g, ' ').trim();
  const cerrado = (id) => p.waitForSelector(`#${id}:not([open])`, { state: 'attached' });
  const abierto = (id) => p.waitForSelector(`#${id}[open]`);
  const trasEstado = () => p.waitForResponse((r) => /\/api\/movimientos\/\d+\/estado$/.test(r.url()));
  const confirmarSi = async () => {
    await abierto('dlg-confirmar');
    await p.waitForFunction(() => !document.querySelector('#confirmar-si').disabled);
    await p.click('#confirmar-si');
    await cerrado('dlg-confirmar');
  };
  const pagoListo = () => p.waitForFunction(() => !document.querySelector('#pago-ok').disabled);
  const hayAviso = (re) => p.waitForFunction((fuente) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(fuente).test(t.textContent)), re.source);

  await p.goto(BASE);
  await p.waitForSelector('#login.visible', { timeout: 20000 });
  await p.fill('#login-usuario', 'prueba_bolsillos');
  await p.fill('#login-pass', CLAVE);
  await p.click('#form-login button[type="submit"]');
  await p.waitForSelector('#login:not(.visible)', { state: 'attached' });

  // ---- a. sin activar no se ve nada de esto ----
  await p.click('#pestanas button[data-vista="movimientos"]');
  await p.waitForSelector('#mov-totales h3');
  await p.selectOption('#mov-mes', String(MES));
  await p.waitForFunction((m) => document.querySelector('#mov-totales h3')?.textContent.includes(m), MES_TXT);
  await fila('Luz').waitFor();
  revisar(!(await p.locator('.bolsillo-bloque, .m-bolsillo, .m-origen').count()), 'sin activar no debería verse nada de los bolsillos en Movimientos');

  // ---- b. el punto de partida ----
  await p.click('#btn-modulos');
  await p.waitForSelector('#dlg-modulos[open] .modulo-fila[data-id="bolsillos"]');
  revisar((await p.locator('#dlg-modulos .modulo-fila[data-id="bolsillos"] button').innerText()).trim() === 'Activar', 'en ➕ debería ofrecer activarla');
  await p.click('#dlg-modulos .modulo-fila[data-id="bolsillos"] button');
  await abierto('dlg-arranque');
  await p.waitForSelector('#arranque-pagado .arranque-fila');
  const enMano = '#form-arranque [name=en_mano]';
  const arranqueListo = () => p.evaluate(() => !document.querySelector('#arranque-ok').disabled);
  revisar((await p.inputValue(enMano)) === '1.300.000', 'debería venir con lo anotado en «¿Dónde tengo la plata?»: ' + await p.inputValue(enMano));
  let cuenta = await texto('#arranque-cuenta');
  revisar(/Arrancaste con \(saldo inicial\) \$ 210\.000/.test(cuenta) && (await p.locator('.arranque-fila').count()) === 2 && await arranqueListo(),
    'con 1.300.000 en mano debería salir un saldo inicial de 210.000, con dos cosas ya pagadas por asignar: ' + cuenta);
  revisar((await p.locator('.arranque-fila select').evaluateAll((xs) => xs.map((x) => x.selectedOptions[0].textContent))).every((t) => t === 'Sugerido: Nómina'),
    'debería sugerir pagar cada cosa con un solo bolsillo, el más lleno');
  // en un teléfono la ventana es alta: el botón de activar tiene que verse sin desplazarse
  await p.setViewportSize({ width: 390, height: 700 });
  const enTelefono = await p.evaluate(() => {
    const boton = document.querySelector('#arranque-ok').getBoundingClientRect();
    const ventana = document.querySelector('#dlg-arranque').getBoundingClientRect();
    return { boton: boton.top >= ventana.top && boton.bottom <= Math.min(ventana.bottom, innerHeight),
      ventana: ventana.top >= 0 && ventana.bottom <= innerHeight && ventana.left >= 0 && ventana.right <= innerWidth };
  });
  revisar(enTelefono.boton && enTelefono.ventana, 'en un teléfono, el punto de partida debería caber con su botón a la vista: ' + JSON.stringify(enTelefono));
  await p.setViewportSize({ width: 1200, height: 900 });
  await p.fill(enMano, '500000');
  cuenta = await texto('#arranque-cuenta');
  revisar(/Te faltan por explicar \$ 590\.000/.test(cuenta) && (await p.locator('.arranque-fila').count()) === 3 &&
    /Ajuste inicial/.test(await texto('#arranque-pagado')), 'con menos plata de la que dicen los registros debería aparecer el ajuste por cubrir: ' + cuenta);
  await p.fill(enMano, '');
  revisar(!(await arranqueListo()) && (await texto('#arranque-cuenta')) === '', 'sin decir cuánto se tiene no debería poderse activar');
  await p.fill(enMano, '1300000');
  // cargarle el Arriendo (300.000) a un saldo inicial de 210.000 no se puede
  const iArriendo = await p.evaluate(() => [...document.querySelectorAll('.arranque-fila')].findIndex((f) => f.textContent.includes('Arriendo')));
  await p.selectOption(`#arranque-pagado select[data-i="${iArriendo}"]`, { label: 'Saldo inicial' });
  revisar(/más de lo que tiene/.test(await texto('#arranque-error')) && !(await arranqueListo()), 'no debería dejar cargarle a un bolsillo más de lo que tiene: ' + await texto('#arranque-error'));
  await p.selectOption(`#arranque-pagado select[data-i="${iArriendo}"]`, 'auto');
  revisar((await texto('#arranque-error')) === '' && await arranqueListo(), 'al volver a lo sugerido debería poderse activar');
  let respuesta = p.waitForResponse((x) => x.url().endsWith('/api/bolsillos/activar'));
  await p.click('#arranque-ok');
  revisar((await respuesta).status() === 200, 'activar desde la pantalla debería dar 200');
  await cerrado('dlg-arranque');
  await hayAviso(/quedó activa/);

  // ---- c. Movimientos con los bolsillos a la vista ----
  await p.waitForSelector('.bolsillo-bloque');
  await fila('Saldo inicial').waitFor();
  let bloque = await texto('.bolsillo-bloque');
  revisar(/Recibido hasta hoy \$ 1\.660\.000/.test(bloque) && /Usado en pagos − \$ 360\.000/.test(bloque) && /Disponible \$ 1\.300\.000/.test(bloque) &&
    /Por recibir: \$ 400\.000/.test(bloque), 'el bloque del mes debería dar recibido, usado y disponible (lo mismo que hay en mano): ' + bloque);
  revisar((await sub('Nómina', '.m-bolsillo')) === 'queda $ 640.000' && /^queda \$ 450\.000/.test(await sub('Mensajería', '.m-bolsillo')) &&
    (await sub('Saldo inicial', '.m-bolsillo')) === 'queda $ 210.000' && (await sub('Prima', '.m-bolsillo')) === '',
    'cada ingreso recibido debería decir cuánto le queda, y el pendiente nada');
  revisar(/^de Nómina · /.test(await sub('Arriendo', '.m-origen')) && (await sub('Luz', '.m-origen')) === '', 'el gasto ya pagado debería decir de dónde salió');
  await cuadra('tras activar en pantalla', 1300000);

  // ---- d. pagar un gasto: la ventana «¿De dónde salió la plata?» ----
  await chip('Luz').click();
  await abierto('dlg-pago');
  let v = await p.evaluate(() => ({
    apagado: document.querySelector('#pago-ok').disabled, foco: document.activeElement ? document.activeElement.id : '',
    opciones: [...document.querySelectorAll('.pago-opcion')].map((o) => o.innerText.replace(/\s+/g, ' ').trim()),
    fecha: document.querySelector('#form-pago [name=fecha]').value,
  }));
  revisar(v.apagado && v.foco === 'pago-no', 'la ventana de pago debería abrir con el botón apagado y el foco en Cancelar: ' + JSON.stringify(v));
  revisar(v.opciones.length === 3 && /Mensajería de .* Disponible \$ 450\.000/.test(v.opciones[0]) && v.fecha === HOY,
    'debería ofrecer los tres bolsillos con lo disponible, y la fecha de hoy: ' + JSON.stringify(v));
  await p.waitForTimeout(600);
  revisar(await p.evaluate(() => document.querySelector('#pago-ok').disabled), 'sin elegir bolsillo el botón no debería encenderse');
  await p.keyboard.press('Enter'); // Enter con el foco en Cancelar: no puede pagar nada
  await cerrado('dlg-pago');
  revisar((await movimientos())[P.luz].estado === 'PDT', 'Enter en la ventana de pago no debería marcar nada');
  await chip('Luz').click();
  await abierto('dlg-pago');
  await opcion('Mensajería').click();
  revisar(/Salen \$ 80\.000 · le quedan \$ 370\.000/.test(await textoDe(opcion('Mensajería'))), 'al elegirlo debería decir cuánto sale y cuánto le queda');
  await pagoListo();
  respuesta = trasEstado();
  await p.click('#pago-ok');
  revisar((await respuesta).status() === 200, 'pagar la Luz desde la pantalla debería dar 200');
  await cerrado('dlg-pago');
  await chip('Luz').and(p.locator('.ok')).waitFor();
  revisar(/^de Mensajería · /.test(await sub('Luz', '.m-origen')), 'la Luz pagada debería decir que salió de Mensajería: ' + await sub('Luz', '.m-origen'));
  revisar(JSON.stringify((await movimientos())[P.luz].pagos.map((x) => [x.origen, x.monto, x.fecha])) === JSON.stringify([['mensajeria', 80000, HOY]]),
    'en el servidor la Luz debería tener su pago de 80.000 con mensajería');

  // repartir entre varios, y en pantalla de teléfono
  await p.setViewportSize({ width: 390, height: 800 });
  await chip('Grande').click();
  await abierto('dlg-pago');
  await opcion('Mensajería').click();
  revisar(/Faltan \$ 830\.000/.test(await texto('#pago-estado')) && await p.evaluate(() => document.querySelector('#pago-ok').disabled),
    'si el bolsillo no alcanza debería decir cuánto falta y no dejar aceptar: ' + await texto('#pago-estado'));
  await opcion('Nómina').click();
  revisar(/Faltan \$ 190\.000/.test(await texto('#pago-estado')), 'con el segundo bolsillo deberían faltar 190.000: ' + await texto('#pago-estado'));
  await opcion('Saldo inicial').click();
  revisar((await texto('#pago-estado')) === '' && /Salen \$ 190\.000 · le quedan \$ 20\.000/.test(await textoDe(opcion('Saldo inicial'))),
    'con el tercero queda cubierto, tomando de él solo lo que faltaba');
  const cabe = await p.evaluate(() => {
    const d = document.querySelector('#dlg-pago').getBoundingClientRect();
    const b = document.querySelector('#pago-ok').getBoundingClientRect();
    return { dentro: d.left >= 0 && d.right <= innerWidth && b.bottom <= innerHeight && b.right <= innerWidth,
      desborde: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  revisar(cabe.dentro && cabe.desborde <= 0, 'en un teléfono la ventana de pago debería caber entera: ' + JSON.stringify(cabe));
  await pagoListo();
  respuesta = trasEstado();
  await p.click('#pago-ok');
  revisar((await respuesta).status() === 200, 'pagar repartiendo desde la pantalla debería dar 200');
  await cerrado('dlg-pago');
  await p.setViewportSize({ width: 1200, height: 900 });
  await chip('Grande').and(p.locator('.ok')).waitFor();
  let b = await bolsillos();
  revisar((await movimientos())[P.grande].pagos.length === 3 && b.mapa[`mensajeria:${PERIODO}`].disponible === 0 &&
    b.mapa[`ingreso:${P.nomina}`].disponible === 0, 'el pago repartido debería dejar tres pagos y vaciar mensajería y la Nómina');

  // no alcanza ni juntando todo: no deja aceptar
  await chip('Imposible').click();
  await abierto('dlg-pago');
  revisar(/no alcanza/.test(await texto('#pago-estado')), 'si no alcanza entre todos debería decirlo: ' + await texto('#pago-estado'));
  await opcion('Saldo inicial').click();
  await p.waitForTimeout(600);
  revisar(await p.evaluate(() => document.querySelector('#pago-ok').disabled), 'si no alcanza, el botón no debería encenderse nunca');
  await p.click('#pago-no');
  await cerrado('dlg-pago');
  revisar((await movimientos())[P.imposible].estado === 'PDT', 'lo que no se pudo pagar sigue en PDT');

  // ---- e. volver a PDT devuelve la plata, y lo dice ----
  await chip('Luz').click();
  await abierto('dlg-confirmar');
  revisar(/\$ 80\.000 vuelven a Mensajería/.test(await texto('#confirmar-msg')), 'al devolver a PDT debería decir a dónde vuelve la plata: ' + await texto('#confirmar-msg'));
  respuesta = trasEstado();
  await confirmarSi();
  await respuesta;
  await chip('Luz').and(p.locator('.pdt')).waitFor();
  revisar((await disponible(MENS)) === 80000 && (await movimientos())[P.luz].pagos.length === 0, 'la plata de la Luz debería volver a mensajería');

  // ---- f. ingresos: recibir, y el que ya pagó cosas no se puede retirar ----
  await chip('Prima').click();
  await abierto('dlg-confirmar');
  revisar(/plata disponible/.test(await texto('#confirmar-msg')), 'recibir un ingreso debería avisar que pasa a ser plata disponible');
  respuesta = trasEstado();
  await confirmarSi();
  await respuesta;
  await fila('Prima').locator('.m-bolsillo').waitFor();
  revisar((await sub('Prima', '.m-bolsillo')) === 'queda $ 400.000', 'la Prima recibida debería decir que le quedan 400.000');

  await chip('Nómina').click();
  await abierto('dlg-bolsillo');
  revisar(/No se puede devolver a PDT/.test(await texto('#dlg-bolsillo-aviso')) && (await p.locator('.bolsillo-pago').count()) === 3 &&
    !(await p.locator('#dlg-confirmar[open]').count()), 'la Nómina con pagos no debería poder volver a PDT: debería mostrar por qué y con qué pagos');
  revisar((await movimientos())[P.nomina].estado === 'OK', 'la Nómina debería seguir en OK');
  // mover uno de sus pagos (el abono del Mercado) a la Prima
  await p.locator('.bolsillo-pago', { hasText: 'Mercado' }).locator('[data-mover]').click();
  await abierto('dlg-pago');
  v = await p.evaluate(() => ({
    mensaje: document.querySelector('#pago-msg').textContent.replace(/\s+/g, ' '), boton: document.querySelector('#pago-ok').textContent,
    fecha: !document.querySelector('#pago-fecha').classList.contains('oculto'),
    opciones: [...document.querySelectorAll('.pago-opcion')].map((o) => [o.querySelector('.pago-nombre').textContent.trim(), o.disabled]),
  }));
  revisar(/A qué bolsillo pasas el pago de \$ 60\.000/.test(v.mensaje) && v.boton === 'Mover' && !v.fecha &&
    !v.opciones.some(([nombre]) => nombre === 'Nómina') && v.opciones.some(([nombre, apagada]) => nombre === 'Saldo inicial' && apagada),
    'mover un pago debería ofrecer los otros bolsillos, sin fecha, y apagar el que no alcanza: ' + JSON.stringify(v));
  await opcion('Prima').click();
  await pagoListo();
  respuesta = p.waitForResponse((x) => /\/api\/pagos\/\d+$/.test(x.url()));
  await p.click('#pago-ok');
  revisar((await respuesta).status() === 200, 'mover el pago desde la pantalla debería dar 200');
  await cerrado('dlg-pago');
  await p.waitForFunction(() => document.querySelectorAll('.bolsillo-pago').length === 2);
  await p.click('#btn-bolsillo-cerrar');
  await cerrado('dlg-bolsillo');
  revisar((await bolsillos()).mapa[`ingreso:${P.prima}`].usado === 60000, 'el pago movido debería contar ahora en la Prima');
  // eliminarla tampoco se puede
  await fila('Nómina').locator('[data-accion="eliminar"]').click();
  await abierto('dlg-bolsillo');
  revisar(/No se puede eliminar/.test(await texto('#dlg-bolsillo-aviso')), 'eliminar un ingreso con pagos debería explicarse igual');
  await p.click('#btn-bolsillo-cerrar');
  await cerrado('dlg-bolsillo');
  revisar(!!(await movimientos())[P.nomina], 'la Nómina no debería haberse eliminado');

  // ---- g. abonos: cada uno sale de un bolsillo ----
  await fila('Mercado').locator('.m-acciones [data-accion="parciales"]').click();
  await abierto('dlg-parciales');
  revisar(/de Prima/.test(await texto('#dlg-parciales-lista')), 'el abono debería decir de qué bolsillo salió: ' + await texto('#dlg-parciales-lista'));
  await p.click('#btn-parciales-agregar');
  await abierto('dlg-parcial');
  revisar(await p.evaluate(() => !document.querySelector('#parcial-bolsillo').classList.contains('oculto') && document.querySelector('#form-parcial [name=bolsillo]').required),
    'el formulario del abono debería pedir de dónde salió la plata');
  await p.fill('#form-parcial [name=monto]', '40000');
  await p.click('#form-parcial button[value="guardar"]');
  await p.waitForTimeout(300);
  revisar((await p.locator('#dlg-parcial[open]').count()) === 1 && (await abonosDe(P.mercado)).length === 1, 'sin elegir bolsillo el abono no debería guardarse');
  await p.selectOption('#form-parcial [name=bolsillo]', `ingreso:${P.prima}`);
  respuesta = p.waitForResponse((x) => /\/api\/movimientos\/\d+\/items$/.test(x.url()) && x.request().method() === 'POST');
  await p.click('#form-parcial button[value="guardar"]');
  revisar((await respuesta).status() === 201, 'guardar el abono con su bolsillo debería dar 201');
  await abierto('dlg-parciales');
  await p.waitForFunction(() => document.querySelectorAll('#dlg-parciales-lista .detalle-fila').length === 2);
  await p.click('#btn-parciales-cerrar');
  await cerrado('dlg-parciales');
  revisar((await bolsillos()).mapa[`ingreso:${P.prima}`].usado === 100000, 'la Prima debería llevar 100.000 usados en los dos abonos');
  // al marcarlo OK faltan 100.000: se puede pagar el resto o cerrarlo en lo pagado
  await fila('Mercado').locator('.m-desglose', { hasText: 'queda $ 100.000' }).waitFor();
  await chip('Mercado').click();
  await abierto('dlg-pago');
  revisar(/Lleva abonados \$ 100\.000 de \$ 200\.000: faltan \$ 100\.000/.test(await texto('#pago-msg')) &&
    (await texto('#pago-cerrar')) === 'Cerrar en lo pagado ($ 100.000)', 'debería ofrecer pagar el resto o cerrar en lo pagado: ' + await texto('#pago-msg'));
  respuesta = trasEstado();
  await p.click('#pago-cerrar');
  revisar((await respuesta).status() === 200, 'cerrar en lo pagado debería dar 200');
  await cerrado('dlg-pago');
  await chip('Mercado').and(p.locator('.ok')).waitFor();
  revisar((await movimientos())[P.mercado].monto === 100000, 'cerrado en lo pagado, el Mercado debería quedar en 100.000');
  await fila('Mercado').locator('.m-acciones [data-accion="parciales"]').click();
  await abierto('dlg-parciales');
  revisar(/ya está en OK/.test(await texto('#dlg-parciales-aviso')) && !(await p.locator('#dlg-parciales-lista .pill-x').count()) &&
    await p.evaluate(() => document.querySelector('#btn-parciales-agregar').classList.contains('oculto')),
    'con el gasto en OK sus abonos deberían verse sin poder tocarse');
  await p.locator('#dlg-parciales-lista .detalle-fila').first().click();
  await p.waitForTimeout(300);
  revisar(!(await p.locator('#dlg-parcial[open]').count()), 'tocar un abono de un gasto en OK no debería abrir su edición');
  await p.click('#btn-parciales-cerrar');
  await cerrado('dlg-parciales');

  // ---- h. editar y crear ----
  await fila('Arriendo').locator('[data-accion="editar"]').click();
  await abierto('dlg-mov');
  revisar(await p.evaluate(() => document.querySelector('#form-mov [name=estado]').disabled), 'al editar, el estado debería estar a la vista pero apagado');
  await p.fill('#form-mov [name=monto]', '250000');
  respuesta = p.waitForResponse((x) => /\/api\/movimientos\/\d+$/.test(x.url()) && x.request().method() === 'PUT');
  await p.click('#form-mov button[value="guardar"]');
  revisar((await respuesta).status() === 200, 'bajarle el monto a un gasto pagado desde su formulario debería dar 200');
  await cerrado('dlg-mov');
  await fila('Arriendo').locator('.m-monto', { hasText: '250.000' }).waitFor();
  revisar((await movimientos())[P.arriendo].pagos[0].monto === 250000, 'el pago del Arriendo debería bajar con él');

  await p.click('#btn-nuevo-mov');
  await abierto('dlg-mov');
  revisar(await p.evaluate(() => !document.querySelector('#form-mov [name=estado]').disabled), 'al crear, el estado sí se puede elegir');
  await p.check('#form-mov [name=repetir]');
  revisar(await p.evaluate(() => { const e = document.querySelector('#form-mov [name=estado]'); return e.disabled && e.value === 'PDT'; }),
    'lo que se repite en varios meses debería nacer en PDT');
  await p.uncheck('#form-mov [name=repetir]');
  await p.selectOption('#form-mov [name=tipo]', 'gasto');
  await p.selectOption('#form-mov [name=estado]', 'OK');
  await p.fill('#form-mov [name=concepto]', 'Nace pagado');
  await p.fill('#form-mov [name=monto]', '10000');
  await p.click('#form-mov button[value="guardar"]');
  await abierto('dlg-pago');
  revisar(/queda ya pagado/.test(await texto('#pago-msg')) && (await texto('#pago-ok')) === 'Guardar pagado', 'crear un gasto ya pagado debería pedir de dónde salió');
  await opcion('Prima').click();
  await pagoListo();
  respuesta = p.waitForResponse((x) => x.url().endsWith('/api/movimientos') && x.request().method() === 'POST');
  await p.click('#pago-ok');
  revisar((await respuesta).status() === 201, 'crear el gasto ya pagado debería dar 201');
  await cerrado('dlg-mov');
  await fila('Nace pagado').waitFor();
  revisar(/^de Prima · /.test(await sub('Nace pagado', '.m-origen')), 'el gasto creado ya pagado debería decir de dónde salió');
  await cuadra('tras editar y crear en pantalla');

  // ---- i. varios a la vez ----
  await p.click('#btn-seleccionar');
  const tocar = (concepto) => fila(concepto).locator('.m-concepto-txt').click();
  const cuentaSel = (re) => p.waitForFunction((fuente) => new RegExp(fuente).test(document.querySelector('#sel-cuenta').textContent.replace(/\s+/g, ' ')), re.source);
  await tocar('Luz');
  await tocar('Agua');
  await cuentaSel(/^2 seleccionados: 2 gastos por \$ 110\.000/);
  await p.click('#sel-barra [data-sel="ok"]');
  await abierto('dlg-pago');
  v = await p.evaluate(() => ({
    mensaje: document.querySelector('#pago-msg').textContent.replace(/\s+/g, ' '), boton: document.querySelector('#pago-ok').textContent,
    opciones: Object.fromEntries([...document.querySelectorAll('.pago-opcion')].map((o) => [o.querySelector('.pago-nombre').textContent.trim(), o.disabled])),
  }));
  revisar(/Marcar como OK 2 movimientos/.test(v.mensaje) && /Hay que pagar \$ 110\.000, con un solo bolsillo/.test(v.mensaje) && v.boton === 'Marcar 2 en OK' &&
    v.opciones['Saldo inicial'] === true && v.opciones.Prima === false,
    'marcar varios debería pedir un solo bolsillo que alcance para la suma: ' + JSON.stringify(v));
  await opcion('Prima').click();
  await pagoListo();
  respuesta = p.waitForResponse((x) => x.url().endsWith('/api/movimientos/lote/editar'));
  await p.click('#pago-ok');
  revisar((await respuesta).status() === 200, 'marcar varios desde la pantalla debería dar 200');
  await cerrado('dlg-pago');
  await chip('Agua').and(p.locator('.ok')).waitFor();
  let m = await movimientos();
  revisar(m[P.luz].estado === 'OK' && m[P.agua].estado === 'OK' && m[P.agua].pagos[0].origen_id === P.prima, 'los dos deberían quedar pagados con la Prima');

  // con un ingreso que ya pagó cosas en la selección, PDT no pasa
  await tocar('Nómina');
  await tocar('Luz');
  await cuentaSel(/^2 seleccionados/);
  await p.click('#sel-barra [data-sel="pdt"]');
  await hayAviso(/No se pueden devolver a PDT/);
  revisar(!(await p.locator('dialog[open]').count()) && (await movimientos())[P.luz].estado === 'OK', 'con un ingreso con pagos en la selección no debería devolver nada a PDT');
  await tocar('Nómina');
  await tocar('Agua');
  await cuentaSel(/^2 seleccionados: 2 gastos/);
  // eliminar los dos pagados devuelve la plata, y deshacer la vuelve a cobrar
  const antesDeBorrar = (await bolsillos()).mapa[`ingreso:${P.prima}`].usado;
  await p.click('#sel-barra [data-sel="eliminar"]');
  await abierto('dlg-confirmar');
  revisar(/vuelve a sus bolsillos/.test(await texto('#confirmar-msg')), 'al eliminar pagados debería decir que la plata vuelve: ' + await texto('#confirmar-msg'));
  respuesta = p.waitForResponse((x) => x.url().endsWith('/api/movimientos/lote/eliminar'));
  await confirmarSi();
  revisar((await respuesta).status() === 200, 'eliminar varios pagados debería dar 200');
  await hayAviso(/2 movimientos eliminados/);
  revisar((await bolsillos()).mapa[`ingreso:${P.prima}`].usado === antesDeBorrar - 110000, 'al eliminarlos, sus 110.000 deberían volver a la Prima');
  respuesta = p.waitForResponse((x) => x.url().endsWith('/api/movimientos/lote/restaurar'));
  await p.locator('.toast button', { hasText: 'Deshacer' }).click();
  revisar((await respuesta).status() === 200, 'deshacer la baja debería dar 200');
  await fila('Agua').waitFor();
  m = await movimientos();
  revisar(m[P.luz] && m[P.agua] && m[P.agua].pagos.length === 1 && (await bolsillos()).mapa[`ingreso:${P.prima}`].usado === antesDeBorrar,
    'al deshacer vuelven los dos gastos con sus pagos');
  await p.click('#sel-salir');
  await cuadra('tras varios a la vez en pantalla');

  // ---- j. Mensajería: la tarjeta «Disponible» y el cuadro ----
  respuesta = p.waitForResponse((x) => x.url().includes('/api/mensajeria?'));
  await p.click('#pestanas button[data-vista="mensajeria"]');
  await respuesta;
  await p.waitForSelector('#men-totales .tarjeta-accion');
  await p.waitForSelector('#arqueo-franjas .franja');
  b = await bolsillos();
  const pesos = (x) => '$ ' + String(Math.round(Math.abs(x))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const tarjeta = await texto('#men-totales .tarjeta-accion');
  revisar(tarjeta.includes('Disponible ' + pesos(b.mapa[`mensajeria:${PERIODO}`].disponible)) && /usados en pagos/.test(tarjeta),
    'la tarjeta debería dar lo que queda de mensajería tras los pagos: ' + tarjeta);
  let cuadro = await texto('#arqueo-resumen');
  revisar(cuadro.includes('Total en mano $ 1.300.000') && cuadro.includes('Deberías tener ' + pesos(b.total)) && /Usado en pagos/.test(cuadro),
    'el cuadro debería comparar lo que hay en mano con lo que queda en todos los bolsillos: ' + cuadro);
  // sobra plata frente a los registros: se registra como ingreso y cuadra
  const sobra = 1300000 - b.total;
  revisar(sobra > 0 && cuadro.includes('Te sobra ' + pesos(sobra)), 'debería decir cuánto sobra: ' + cuadro);
  await p.click('#arqueo-ajuste');
  await abierto('dlg-confirmar');
  revisar(new RegExp(`Registrar \\${pesos(sobra)} como un ingreso de hoy`).test(await texto('#confirmar-msg')), 'el ajuste debería decir qué va a registrar: ' + await texto('#confirmar-msg'));
  respuesta = p.waitForResponse((x) => x.url().endsWith('/api/movimientos') && x.request().method() === 'POST');
  await confirmarSi();
  revisar((await respuesta).status() === 201, 'registrar el sobrante debería dar 201');
  await p.waitForFunction(() => /Todo cuadra/.test(document.querySelector('#arqueo-resumen').textContent));
  m = await movimientos();
  revisar(Object.values(m).some((x) => x.concepto === 'Ajuste: plata sin registrar' && x.tipo === 'ingreso' && x.monto === sobra && x.recibido_el === HOY),
    'el sobrante debería quedar como un ingreso de ajuste ya recibido');
  await cuadra('tras registrar el sobrante', 1300000);
  // falta plata frente a los registros: se registra como gasto, diciendo de qué bolsillo falta
  const efectivo = (await yo('/api/franjas')).cuerpo.find((f) => f.nombre === 'Efectivo');
  await yo('/api/franjas/' + efectivo.id, put({ nombre: 'Efectivo', monto: 650000 }));
  await p.reload();
  await p.waitForSelector('#login:not(.visible)', { state: 'attached' });
  // hasta que la app termina de arrancar (ya llenó los meses) no se tocan pestañas
  await p.waitForFunction(() => document.querySelector('#men-mes').options.length === 12);
  respuesta = p.waitForResponse((x) => x.url().includes('/api/mensajeria?'));
  await p.click('#pestanas button[data-vista="mensajeria"]');
  await respuesta;
  await p.waitForFunction(() => /Te falta/.test(document.querySelector('#arqueo-resumen').textContent));
  revisar((await texto('#arqueo-resumen')).includes('Te falta $ 50.000'), 'debería decir que faltan 50.000: ' + await texto('#arqueo-resumen'));
  await p.click('#arqueo-ajuste');
  await abierto('dlg-pago');
  revisar(/Registrar \$ 50\.000 como un gasto de hoy/.test(await texto('#pago-msg')) && (await texto('#pago-ok')) === 'Registrar gasto', 'el ajuste por faltante debería pedir de qué bolsillo falta la plata');
  await opcion('Prima').click();
  await pagoListo();
  respuesta = p.waitForResponse((x) => x.url().endsWith('/api/movimientos') && x.request().method() === 'POST');
  await p.click('#pago-ok');
  revisar((await respuesta).status() === 201, 'registrar el faltante debería dar 201');
  await cerrado('dlg-pago');
  await p.waitForFunction(() => /Todo cuadra/.test(document.querySelector('#arqueo-resumen').textContent));
  await cuadra('tras registrar el faltante', 1250000);
  // la tarjeta abre lo pagado con la plata de mensajería
  await p.click('#men-totales .tarjeta-accion');
  await abierto('dlg-bolsillo');
  revisar(/Mensajería/.test(await texto('#dlg-bolsillo-titulo')) && (await p.locator('.bolsillo-pago').count()) >= 1, 'la tarjeta debería abrir los pagos hechos con mensajería');
  await p.click('#btn-bolsillo-cerrar');
  await cerrado('dlg-bolsillo');

  // ---- k. desactivar ----
  await p.click('#btn-modulos');
  await p.waitForSelector('#dlg-modulos[open] .modulo-fila[data-id="bolsillos"]');
  revisar((await p.locator('#dlg-modulos .modulo-fila[data-id="bolsillos"] button').innerText()).trim() === 'Desactivar', 'ya activa, en ➕ debería ofrecer desactivarla');
  await p.click('#dlg-modulos .modulo-fila[data-id="bolsillos"] button');
  await abierto('dlg-confirmar');
  v = await p.evaluate(() => ({ texto: document.querySelector('#confirmar-msg').textContent, apagado: document.querySelector('#confirmar-si').disabled,
    rojo: document.querySelector('#confirmar-si').classList.contains('btn-peligro-solido') }));
  revisar(/Se borra el registro de dónde salió cada pago/.test(v.texto) && /Tus movimientos no se tocan/.test(v.texto) && v.apagado && v.rojo,
    'desactivar debería avisar qué se borra, en rojo y con el botón apagado un instante: ' + JSON.stringify(v));
  respuesta = p.waitForResponse((x) => x.url().endsWith('/api/modulos/bolsillos'));
  await p.waitForFunction(() => !document.querySelector('#confirmar-si').disabled);
  await p.click('#confirmar-si');
  revisar((await respuesta).status() === 200, 'desactivar debería dar 200');
  await p.waitForSelector('#dlg-modulos[open] .modulo-fila[data-id="bolsillos"] button.primario');
  await p.click('#modulos-cerrar');
  revisar((await bolsillos()).activo === false && Object.keys(await movimientos()).length > 8, 'al desactivar se apaga la funcionalidad y los movimientos siguen ahí');
  await p.click('#pestanas button[data-vista="movimientos"]');
  await p.waitForSelector('#mov-cards .mov-item');
  await p.waitForTimeout(400);
  revisar(!(await p.locator('.bolsillo-bloque, .m-bolsillo, .m-origen').count()), 'desactivada, Movimientos debería verse como siempre');
}

const nav = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const p = await (await nav.newContext({ viewport: { width: 1200, height: 900 }, locale: 'es-CO' })).newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errores.push('JS: ' + e));
  await probarPantallas(p);
  console.log('  pantallas: punto de partida, pagar, repartir, mover, abonos, varios a la vez, Mensajería y desactivar');
} catch (e) {
  // Si un paso se queda esperando algo que no llega, que no se pierda lo que
  // ya se había detectado: suele ser la causa de que no llegue.
  errores.push('la prueba en pantalla se interrumpió: ' + String(e.message || e).split('\n')[0]);
} finally {
  await nav.close();
}

await reiniciar(yo);
await reiniciar(otro);

console.log(errores.length ? 'ERRORES:\n' + errores.join('\n')
  : 'OK — los bolsillos cumplen las dos reglas: ningún gasto pagado sin origen y ningún bolsillo con más cargado de lo que tiene.');
process.exit(errores.length ? 1 : 0);
