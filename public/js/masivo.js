'use strict';
/* global $, HOY, MESES, api, esc, fmt, numeroDinero, cargarAnios, cargarMovimientos, toast, conBolsillos */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ============================================================= ALTAS MASIVAS
// Dos formas de cargar varios meses de una vez:
//   - repetir: el mismo gasto o ingreso en un rango de meses (desde "+ Agregar");
//   - copiar un mes: llevar los movimientos de un mes a otros ("Copiar mes…").
//
// En las dos el usuario ve ANTES cuántos movimientos saldrán, en qué meses y
// por cuánto. El botón de aceptar solo se enciende cuando ese resumen está al
// día, y lo que se envía es exactamente la lista de la que salió el resumen:
// cualquier cambio en el formulario la invalida al instante y la recalcula.

const MAX_MESES_LOTE = 24;
const TOPE_LOTE = 1000; // el mismo que aplica el servidor
const ESPERA_RESUMEN_MS = 250;
const DIACRITICOS = new RegExp('[\\u0300-\\u036f]', 'g');

const opcionesDeMes = () => MESES.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
const nombreMes = (m) => `${MESES[m.mes - 1]} ${m.anio}`;
const ordenMes = (m) => m.anio * 12 + m.mes;
const enumerar = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
const cuantos = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

// Los meses desde uno hasta otro, ambos incluidos, como [{ anio, mes }].
// Si el rango no vale, devuelve en su lugar un texto con el motivo.
function rangoMeses(anioIni, mesIni, anioFin, mesFin) {
  const validos = [anioIni, anioFin].every((a) => Number.isInteger(a) && a >= 2000 && a <= 2100) &&
    [mesIni, mesFin].every((m) => Number.isInteger(m) && m >= 1 && m <= 12);
  if (!validos) return 'Elige el mes y el año de inicio y de fin.';
  const ini = anioIni * 12 + mesIni - 1;
  const fin = anioFin * 12 + mesFin - 1;
  if (fin < ini) return 'El mes final no puede ser anterior al inicial.';
  if (fin - ini + 1 > MAX_MESES_LOTE) return `Son demasiados meses de una vez: el máximo es ${MAX_MESES_LOTE}.`;
  const meses = [];
  for (let k = ini; k <= fin; k++) meses.push({ anio: Math.floor(k / 12), mes: (k % 12) + 1 });
  return meses;
}

// "de Enero 2027 a Diciembre 2027" si son seguidos; si hay huecos, uno por uno:
// "Enero, Marzo y Abril de 2027; Enero de 2028".
function listaMeses(meses) {
  if (meses.length === 1) return nombreMes(meses[0]);
  const seguidos = meses.every((m, i) => i === 0 || ordenMes(m) - ordenMes(meses[i - 1]) === 1);
  if (seguidos) return `de ${nombreMes(meses[0])} a ${nombreMes(meses[meses.length - 1])}`;
  const porAnio = new Map();
  for (const m of meses) (porAnio.get(m.anio) || porAnio.set(m.anio, []).get(m.anio)).push(MESES[m.mes - 1]);
  return [...porAnio].map(([anio, nombres]) => `${enumerar(nombres)} de ${anio}`).join('; ');
}

// Para decidir si un concepto "ya existe" en un mes se compara sin tildes, sin
// mayúsculas y sin espacios de sobra, y siempre dentro del mismo tipo: un
// ingreso "Arriendo" no cuenta como el gasto "Arriendo".
const claveConcepto = (tipo, concepto) =>
  `${tipo}|${String(concepto).normalize('NFD').replace(DIACRITICOS, '').toLowerCase().trim().replace(/\s+/g, ' ')}`;

// Qué conceptos hay ya en cada mes: Map de ordenMes -> Set de claves.
// `cache` guarda lo pedido por año mientras el diálogo está abierto, para no
// repetir la consulta con cada tecla.
async function existentesPorMes(meses, cache) {
  const anios = [...new Set(meses.map((m) => m.anio))];
  await Promise.all(anios.filter((a) => !cache.has(a)).map(async (a) => {
    cache.set(a, (await api('/api/movimientos?anio=' + a)).filter((m) => !m.virtual));
  }));
  const mapa = new Map();
  for (const a of anios) {
    for (const m of cache.get(a)) {
      const k = ordenMes(m);
      (mapa.get(k) || mapa.set(k, new Set()).get(k)).add(claveConcepto(m.tipo, m.concepto));
    }
  }
  return mapa;
}

// Envía el lote: entra todo o no entra nada. Después vuelve a pedir los años,
// por si se crearon movimientos en uno que aún no estaba en los selectores.
async function crearLote(filas) {
  const r = await api('/api/movimientos/lote', { method: 'POST', body: JSON.stringify({ movimientos: filas }) });
  // Si esto falla, el lote YA está creado: no puede contarse como un fallo del
  // alta, o quien lo vea reintentaría y lo duplicaría. api() ya avisó.
  try { await cargarAnios(true); } catch { /* los años se refrescan al recargar */ }
  return r.creados;
}

function pintarResumen(p, texto, error = false) {
  p.textContent = texto;
  p.classList.toggle('error', error);
}
// Cuando falla la consulta de la que sale el resumen (api() ya mostró el aviso)
const SIN_REVISAR = 'No se pudo consultar. Revisa tu conexión: se vuelve a intentar al cambiar cualquier dato.';

// ---------------------------------------- repetir un movimiento en varios meses
const formMov = $('#form-mov');
const btnGuardarMov = formMov.querySelector('button[value="guardar"]');
formMov.hastaMes.innerHTML = opcionesDeMes();

let planRepetir = null;      // { meses } con el resumen al día; null mientras no
let cacheRepetir = new Map();
let turnoRepetir = 0;        // descarta los cálculos viejos que llegan tarde
let tempRepetir = null;
let firmaRepetir = '';       // de qué valores del formulario salió el plan

// Todo lo que decide el plan y su resumen. El estado y la nota no entran: no
// cambian qué meses se crean, y se leen del formulario al guardar.
const firmaDeRepetir = () => JSON.stringify(['repetir', 'anio', 'mes', 'hastaAnio', 'hastaMes', 'tipo', 'concepto', 'monto', 'omitir']
  .map((n) => (formMov[n].type === 'checkbox' ? formMov[n].checked : formMov[n].value)));

// Lo llama movimientos.js al abrir el formulario: al crear se ofrece repetir,
// al editar no (editar varios a la vez es otra cosa).
function prepararRepetir(creando) {
  clearTimeout(tempRepetir);
  turnoRepetir++;
  planRepetir = null;
  firmaRepetir = '';
  cacheRepetir = new Map();
  formMov.repetir.checked = false;
  $('#mov-repetir').classList.toggle('oculto', !creando);
  $('#mov-repetir-rango').classList.add('oculto');
  pintarResumen($('#mov-repetir-resumen'), '');
  btnGuardarMov.disabled = false;
  btnGuardarMov.textContent = 'Guardar';
}

async function recalcularRepetir() {
  const f = formMov;
  const turno = ++turnoRepetir;
  const resumen = $('#mov-repetir-resumen');
  const meses = rangoMeses(+f.anio.value, +f.mes.value, +f.hastaAnio.value, +f.hastaMes.value);
  if (typeof meses === 'string') { pintarResumen(resumen, meses, true); return; }
  const concepto = f.concepto.value.trim();
  let destino = meses;
  let omitidos = [];
  if (f.omitir.checked && concepto) {
    pintarResumen(resumen, 'Revisando en qué meses ya existe…');
    let existentes;
    try {
      existentes = await existentesPorMes(meses, cacheRepetir);
    } catch {
      if (turno !== turnoRepetir) return;
      firmaRepetir = ''; // para que el siguiente cambio lo vuelva a intentar
      pintarResumen(resumen, SIN_REVISAR, true);
      return;
    }
    if (turno !== turnoRepetir) return; // el formulario cambió mientras tanto
    const clave = claveConcepto(f.tipo.value, concepto);
    omitidos = meses.filter((m) => existentes.get(ordenMes(m))?.has(clave));
    destino = meses.filter((m) => !omitidos.includes(m));
  }
  if (!destino.length) {
    pintarResumen(resumen, `"${concepto}" ya existe en ${meses.length === 1 ? 'ese mes' : 'todos esos meses'}: no hay nada que crear.`, true);
    return;
  }
  const monto = numeroDinero(f.monto.value);
  let texto = `${destino.length === 1 ? 'Se creará' : 'Se crearán'} ${cuantos(destino.length, 'movimiento', 'movimientos')}: ${listaMeses(destino)}`;
  if (monto && destino.length > 1) texto += ` · ${fmt(monto * destino.length)} en total`;
  texto += '.';
  if (omitidos.length) texto += ` ${omitidos.length === 1 ? 'Se omite' : 'Se omiten'} ${listaMeses(omitidos)}, donde ya existe.`;
  pintarResumen(resumen, texto);
  planRepetir = { meses: destino };
  btnGuardarMov.disabled = false;
  btnGuardarMov.textContent = `Crear ${destino.length}`;
}

// Cualquier cambio deja el plan sin valor AL INSTANTE (y el botón apagado) y
// lo recalcula tras una pausa breve: así nunca se envía una lista que no
// corresponde a lo que el formulario dice en ese momento.
// Solo cuenta lo que cambia de verdad: al pulsar el botón, el campo que tenía
// el foco avisa de un "change" aunque su valor sea el mismo, y sin esta
// comparación el botón se apagaba justo en el momento del clic.
function programarRepetir() {
  const firma = firmaDeRepetir();
  if (firma === firmaRepetir) return;
  firmaRepetir = firma;
  clearTimeout(tempRepetir);
  turnoRepetir++;
  planRepetir = null;
  if (!formMov.repetir.checked) {
    btnGuardarMov.disabled = false;
    btnGuardarMov.textContent = 'Guardar';
    return;
  }
  btnGuardarMov.disabled = true;
  btnGuardarMov.textContent = 'Crear';
  tempRepetir = setTimeout(recalcularRepetir, ESPERA_RESUMEN_MS);
}

formMov.repetir.addEventListener('change', () => {
  const activo = formMov.repetir.checked;
  $('#mov-repetir-rango').classList.toggle('oculto', !activo);
  // Por defecto, hasta diciembre del año de inicio: el caso de armar un año
  if (activo && !formMov.hastaAnio.value) {
    formMov.hastaAnio.value = formMov.anio.value;
    formMov.hastaMes.value = '12';
  }
  // Con «Plata por bolsillos», lo que se repite nace en PDT: marcar algo como
  // pagado es decir de qué bolsillo salió la plata, y eso va de a un gasto
  if (conBolsillos()) {
    if (activo) formMov.estado.value = 'PDT';
    formMov.estado.disabled = activo;
    formMov.estado.title = activo ? 'Lo que se repite en varios meses nace en PDT' : '';
  }
});
formMov.addEventListener('input', programarRepetir);
formMov.addEventListener('change', programarRepetir);

// Lo llama movimientos.js al guardar con "Repetir" marcado. Devuelve false si
// no se creó nada (el resumen no estaba al día, o el servidor lo rechazó).
async function guardarRepetido(datos) {
  if (!planRepetir) return false;
  const filas = planRepetir.meses.map((m) => ({ ...datos, anio: m.anio, mes: m.mes }));
  planRepetir = null;              // apagar antes de enviar evita el doble clic
  btnGuardarMov.disabled = true;
  try {
    const creados = await crearLote(filas);
    toast(`${cuantos(creados, 'movimiento creado', 'movimientos creados')}: ${listaMeses(filas)}`);
    return true;
  } catch {
    firmaRepetir = '';             // api() ya avisó del error; se recalcula
    programarRepetir();            // para dejar reintentar
    return false;
  }
}

// ---------------------------------------------------- copiar un mes a otros
const dlgCopiar = $('#dlg-copiar');
const formCopiar = $('#form-copiar');
const btnCopiar = $('#copiar-guardar');
for (const nombre of ['mes', 'desdeMes', 'hastaMes']) formCopiar[nombre].innerHTML = opcionesDeMes();

let origenCopiar = [];       // los movimientos del mes de origen
let planCopiar = null;       // { filas, meses } con el resumen al día
let cacheCopiar = new Map();
let turnoCopiar = 0;
let turnoOrigen = 0;
let origenPedido = '';       // qué mes de origen se pidió por última vez
let tempCopiar = null;
let firmaCopiar = '';        // de qué valores del formulario salió el plan

// Igual que firmaDeRepetir: la lista de origen que hay cargada, qué está
// marcado en ella, el rango de destino y si se omite lo que ya existe.
const firmaDeCopiar = () => JSON.stringify([
  turnoOrigen, origenCopiar.length,
  [...document.querySelectorAll('#copiar-lista input:checked')].map((c) => c.dataset.i),
  ...['desdeAnio', 'desdeMes', 'hastaAnio', 'hastaMes'].map((n) => formCopiar[n].value),
  formCopiar.omitir.checked,
]);

function pintarListaCopiar() {
  const grupo = (titulo, tipo) => {
    const items = origenCopiar.map((m, i) => ({ m, i })).filter((x) => x.m.tipo === tipo);
    if (!items.length) return '';
    return `<div class="copiar-grupo">${titulo}</div>` + items.map(({ m, i }) => `
      <label class="casilla copiar-fila"><input type="checkbox" data-i="${i}" checked>
        <span class="copiar-concepto">${esc(m.concepto)}</span>
        <span class="copiar-monto">${fmt(m.monto)}</span></label>`).join('');
  };
  $('#copiar-lista').innerHTML = origenCopiar.length
    ? grupo('💰 Ingresos', 'ingreso') + grupo('💸 Gastos', 'gasto')
    : '<div class="mov-vacio-col">Ese mes no tiene movimientos.</div>';
}

const claveOrigenCopiar = () => `${formCopiar.anio.value}-${formCopiar.mes.value}`;

async function cargarOrigenCopiar() {
  const f = formCopiar;
  const turno = ++turnoOrigen;
  origenPedido = claveOrigenCopiar();
  // Mientras llega la lista nueva no hay plan que valga (tampoco el que
  // hubiera quedado de la vez anterior que se abrió el diálogo)
  clearTimeout(tempCopiar);
  turnoCopiar++;
  planCopiar = null;
  btnCopiar.disabled = true;
  btnCopiar.textContent = 'Copiar';
  origenCopiar = [];
  $('#copiar-lista').innerHTML = '<div class="mov-vacio-col">Cargando…</div>';
  const anio = +f.anio.value;
  const mes = +f.mes.value;
  if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) { pintarListaCopiar(); programarCopiar(); return; }
  let filas;
  try {
    filas = (await api(`/api/movimientos?anio=${anio}&mes=${mes}`)).filter((m) => !m.virtual);
  } catch {
    if (turno !== turnoOrigen) return;
    origenPedido = ''; // para que el siguiente cambio lo vuelva a pedir
    $('#copiar-lista').innerHTML = '<div class="mov-vacio-col">No se pudo cargar ese mes.</div>';
    pintarResumen($('#copiar-resumen'), SIN_REVISAR, true);
    return;
  }
  if (turno !== turnoOrigen) return; // se eligió otro mes mientras llegaba
  origenCopiar = filas;
  pintarListaCopiar();
  programarCopiar();
}

async function recalcularCopiar() {
  const f = formCopiar;
  const turno = ++turnoCopiar;
  const resumen = $('#copiar-resumen');
  const marcados = [...document.querySelectorAll('#copiar-lista input:checked')].map((c) => origenCopiar[+c.dataset.i]);
  $('#copiar-cuenta').textContent = origenCopiar.length ? `${marcados.length} de ${origenCopiar.length} marcados` : '';
  if (!origenCopiar.length) { pintarResumen(resumen, 'Elige un mes de origen que tenga movimientos.', true); return; }
  if (!marcados.length) { pintarResumen(resumen, 'Marca al menos un movimiento.', true); return; }
  const rango = rangoMeses(+f.desdeAnio.value, +f.desdeMes.value, +f.hastaAnio.value, +f.hastaMes.value);
  if (typeof rango === 'string') { pintarResumen(resumen, rango, true); return; }
  // El mes de origen nunca es destino: copiarlo sobre sí mismo lo duplicaría
  const origen = { anio: +f.anio.value, mes: +f.mes.value };
  const meses = rango.filter((m) => ordenMes(m) !== ordenMes(origen));
  if (!meses.length) { pintarResumen(resumen, 'Elige meses distintos del mes de origen.', true); return; }
  let existentes = new Map();
  if (f.omitir.checked) {
    pintarResumen(resumen, 'Revisando qué hay ya en esos meses…');
    try {
      existentes = await existentesPorMes(meses, cacheCopiar);
    } catch {
      if (turno !== turnoCopiar) return;
      firmaCopiar = ''; // para que el siguiente cambio lo vuelva a intentar
      pintarResumen(resumen, SIN_REVISAR, true);
      return;
    }
    if (turno !== turnoCopiar) return; // el formulario cambió mientras tanto
  }
  const filas = [];
  const conAlgo = [];
  let omitidos = 0;
  for (const m of meses) {
    const antes = filas.length;
    for (const x of marcados) {
      if (existentes.get(ordenMes(m))?.has(claveConcepto(x.tipo, x.concepto))) { omitidos++; continue; }
      filas.push({ anio: m.anio, mes: m.mes, tipo: x.tipo, monto: x.monto, concepto: x.concepto, estado: 'PDT', nota: null });
    }
    if (filas.length > antes) conAlgo.push(m);
  }
  if (!filas.length) { pintarResumen(resumen, 'Todo eso ya existe en los meses elegidos: no hay nada que copiar.', true); return; }
  if (filas.length > TOPE_LOTE) {
    pintarResumen(resumen, `Saldrían ${filas.length} movimientos, demasiados de una vez (el máximo es ${TOPE_LOTE}). ` +
      'Elige menos meses o desmarca algunos.', true);
    return;
  }
  const total = filas.reduce((s, x) => s + x.monto, 0);
  let texto = `${filas.length === 1 ? 'Se creará' : 'Se crearán'} ${cuantos(filas.length, 'movimiento', 'movimientos')} ` +
    `en ${cuantos(conAlgo.length, 'mes', 'meses')} (${listaMeses(conAlgo)}) · ${fmt(total)} en total.`;
  if (omitidos) texto += ` ${omitidos === 1 ? 'Se omite 1 que ya existe' : `Se omiten ${omitidos} que ya existen`}.`;
  if (meses.length !== rango.length) texto += ` ${nombreMes(origen)} se salta por ser el mes de origen.`;
  pintarResumen(resumen, texto);
  planCopiar = { filas, meses: conAlgo };
  btnCopiar.disabled = false;
  btnCopiar.textContent = `Copiar ${filas.length}`;
}

// Igual que en repetir: el plan se invalida al instante y se recalcula después,
// pero solo si algo cambió de verdad
function programarCopiar() {
  const firma = firmaDeCopiar();
  if (firma === firmaCopiar) return;
  firmaCopiar = firma;
  clearTimeout(tempCopiar);
  turnoCopiar++;
  planCopiar = null;
  btnCopiar.disabled = true;
  btnCopiar.textContent = 'Copiar';
  tempCopiar = setTimeout(recalcularCopiar, ESPERA_RESUMEN_MS);
}

$('#btn-copiar-mes').addEventListener('click', () => {
  const f = formCopiar;
  f.reset();
  cacheCopiar = new Map();
  firmaCopiar = '';
  // Por defecto: del mes que se está viendo (o el actual) al mes siguiente
  const anio = +$('#mov-anio').value || HOY.getFullYear();
  const mes = +$('#mov-mes').value || HOY.getMonth() + 1;
  const siguiente = { anio: mes === 12 ? anio + 1 : anio, mes: mes === 12 ? 1 : mes + 1 };
  f.anio.value = anio;
  f.mes.value = mes;
  f.desdeAnio.value = f.hastaAnio.value = siguiente.anio;
  f.desdeMes.value = f.hastaMes.value = siguiente.mes;
  pintarResumen($('#copiar-resumen'), '');
  $('#copiar-cuenta').textContent = '';
  dlgCopiar.showModal();
  cargarOrigenCopiar();
});

function alCambiarCopiar() {
  // Cambiar el mes de origen trae otra lista; lo demás solo cambia el resumen.
  // (Un mismo cambio llega dos veces, como "input" y como "change".)
  if (claveOrigenCopiar() !== origenPedido) cargarOrigenCopiar();
  else programarCopiar();
}
formCopiar.addEventListener('input', alCambiarCopiar);
formCopiar.addEventListener('change', alCambiarCopiar);

function marcarTodosCopiar(marcar) {
  document.querySelectorAll('#copiar-lista input[type="checkbox"]').forEach((c) => { c.checked = marcar; });
  programarCopiar();
}
$('#copiar-todos').addEventListener('click', () => marcarTodosCopiar(true));
$('#copiar-ninguno').addEventListener('click', () => marcarTodosCopiar(false));

formCopiar.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgCopiar.close(); return; }
  if (!planCopiar) return;
  const { filas, meses } = planCopiar;
  planCopiar = null;               // apagar antes de enviar evita el doble clic
  btnCopiar.disabled = true;
  try {
    const creados = await crearLote(filas);
    toast(`${cuantos(creados, 'movimiento copiado', 'movimientos copiados')}: ${listaMeses(meses)}`);
  } catch {
    firmaCopiar = '';              // api() ya avisó del error; se recalcula
    programarCopiar();             // para dejar reintentar
    return;
  }
  dlgCopiar.close();
  cargarMovimientos();
});
