'use strict';
/* global $, api, confirmar, fmt, numeroDinero, toast, movsCache, cargarMovimientos,
   claveConcepto, cuantos, enumerar, listaMeses, ordenMes, conBolsillos, marcarVariosConBolsillos,
   impedirBorradoDeVarios, impedirMontoDeVarios */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ============================================================= SELECCIÓN
// El modo «Seleccionar» de Movimientos: se marcan varios y se les aplica una
// acción a todos (marcar OK o PDT, cambiar el monto o el concepto, eliminar).
//
// Es donde un error cuesta más, así que:
//   - solo puede estar seleccionado lo que se VE: lo que sale de la vista al
//     cambiar un filtro se suelta, y la barra cuenta siempre lo que hay marcado;
//   - en este modo la fila no edita, ni borra, ni cambia el estado: solo se marca;
//   - cada acción pide confirmación diciendo cuántos son, de qué meses y por
//     cuánto, con el botón de aceptar apagado un instante;
//   - eliminar se puede deshacer durante unos segundos;
//   - tras cada acción la selección se vacía: la siguiente hay que volver a
//     marcarla a propósito.

const vistaMov = $('#vista-movimientos');
const barraSel = $('#sel-barra');
const seleccion = new Set(); // ids de los movimientos marcados
let modoSeleccion = false;

const SEGUNDOS_PARA_DESHACER = 10;
const post = (cuerpo) => ({ method: 'POST', body: JSON.stringify(cuerpo) });
const filasSeleccionadas = () => movsCache.filter((m) => m.id && seleccion.has(m.id));
const sumar = (filas) => filas.reduce((s, m) => s + m.monto, 0);

// "10 gastos por $ 9.600.000 y 2 ingresos por $ 2.000.000"
function importes(filas) {
  const gastos = filas.filter((m) => m.tipo === 'gasto');
  const ingresos = filas.filter((m) => m.tipo === 'ingreso');
  return enumerar([
    gastos.length ? `${cuantos(gastos.length, 'gasto', 'gastos')} por ${fmt(sumar(gastos))}` : '',
    ingresos.length ? `${cuantos(ingresos.length, 'ingreso', 'ingresos')} por ${fmt(sumar(ingresos))}` : '',
  ].filter(Boolean));
}

// Lo que dice cada confirmación para que se pueda reconocer qué se va a tocar:
// cuántos y por cuánto, de qué meses y con qué conceptos.
function describir(filas) {
  const meses = [...new Map(filas.map((m) => [ordenMes(m), { anio: m.anio, mes: m.mes }])).values()]
    .sort((a, b) => ordenMes(a) - ordenMes(b));
  const conceptos = [...new Map(filas.map((m) => [claveConcepto(m.tipo, m.concepto), `"${m.concepto}"`])).values()];
  const nombres = conceptos.length <= 3 ? enumerar(conceptos)
    : `${conceptos.slice(0, 2).join(', ')} y ${conceptos.length - 2} conceptos más`;
  // listaMeses ya dice "de … a …" cuando son seguidos; si no, hay que ponerle el "de"
  const cuando = listaMeses(meses);
  return `${filas.length === 1 ? 'Es' : 'Son'} ${importes(filas)}, ${cuando.startsWith('de ') ? cuando : 'de ' + cuando}: ${nombres}.`;
}

// Pone la pantalla de acuerdo con `seleccion`. Se llama tras cada clic y cada
// vez que la tabla se vuelve a dibujar.
function pintarSeleccion() {
  const visibles = new Set(movsCache.filter((m) => m.id).map((m) => m.id));
  for (const id of [...seleccion]) if (!visibles.has(id)) seleccion.delete(id);

  document.querySelectorAll('#mov-cards .mov-item[data-id]').forEach((fila) => {
    const marcada = seleccion.has(+fila.dataset.id);
    fila.classList.toggle('seleccionada', marcada);
    fila.querySelector('.m-sel').checked = marcada;
  });
  document.querySelectorAll('#mov-cards .mes-card').forEach((card) => {
    const boton = card.querySelector('.m-sel-mes');
    if (!boton) return; // la tarjeta de "Sin movimientos con estos filtros"
    const ids = [...card.querySelectorAll('.mov-item[data-id]')].map((f) => +f.dataset.id);
    boton.disabled = !ids.length;
    boton.textContent = ids.length && ids.every((id) => seleccion.has(id)) ? 'Quitar el mes' : 'Seleccionar el mes';
  });

  const filas = filasSeleccionadas();
  $('#sel-cuenta').textContent = filas.length
    ? `${cuantos(filas.length, 'seleccionado', 'seleccionados')}: ${importes(filas)}`
    : 'Toca los movimientos que quieras seleccionar';
  barraSel.querySelectorAll('[data-sel]').forEach((b) => { b.disabled = !filas.length; });
}

function ponerModoSeleccion(activo) {
  modoSeleccion = activo;
  seleccion.clear();
  vistaMov.classList.toggle('modo-seleccion', activo);
  barraSel.classList.toggle('oculto', !activo);
  $('#btn-seleccionar').textContent = activo ? 'Salir de selección' : 'Seleccionar';
  pintarSeleccion();
}

$('#btn-seleccionar').addEventListener('click', () => ponerModoSeleccion(!modoSeleccion));
$('#sel-salir').addEventListener('click', () => ponerModoSeleccion(false));

// La barra mide distinto según el ancho de la pantalla y lo que diga (en un
// teléfono angosto los botones se parten en más filas). Aquí se le cuenta a la
// hoja de estilos su alto real, 0 cuando no se ve: es lo que suben los avisos
// y el hueco que se deja al final de la tabla, para que ni el «Deshacer» quede
// encima de la barra ni la barra tape las últimas filas.
// Se anota en el cuadro siguiente y no aquí mismo: ese hueco puede hacer salir
// la barra de desplazamiento, que estrecha esta barra y la vuelve a cambiar, y
// el navegador da por error que un observador se dispare a sí mismo.
new ResizeObserver(() => {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--alto-barra-sel', `${barraSel.offsetHeight}px`);
  });
}).observe(barraSel);

// En la fase de CAPTURA, antes que el manejador normal de la tabla: en este
// modo un clic en la fila (también sobre ✏️, 🗑️ o el chip) solo la marca.
$('#mov-cards').addEventListener('click', (e) => {
  if (!modoSeleccion) return;
  e.stopPropagation();
  const delMes = e.target.closest('.m-sel-mes');
  if (delMes) {
    const ids = [...delMes.closest('.mes-card').querySelectorAll('.mov-item[data-id]')].map((f) => +f.dataset.id);
    const todos = ids.every((id) => seleccion.has(id));
    for (const id of ids) { if (todos) seleccion.delete(id); else seleccion.add(id); }
    pintarSeleccion();
    return;
  }
  const fila = e.target.closest('.mov-item[data-id]');
  if (!fila) return; // la fila AUTO de mensajería no se puede marcar
  const id = +fila.dataset.id;
  // Si el clic fue en la casilla, ella ya cambió sola: se sigue lo que diga
  const casilla = fila.querySelector('.m-sel');
  const marcar = e.target === casilla ? casilla.checked : !seleccion.has(id);
  if (marcar) seleccion.add(id); else seleccion.delete(id);
  pintarSeleccion();
}, true);

// Cada vez que la tabla se vuelve a dibujar (otro filtro, tras guardar…) hay
// que volver a marcar las casillas y soltar lo que ya no esté a la vista.
new MutationObserver(pintarSeleccion).observe($('#mov-cards'), { childList: true });

// ---- las acciones de la barra ----
function agregarMismoConcepto() {
  const claves = new Set(filasSeleccionadas().map((m) => claveConcepto(m.tipo, m.concepto)));
  let nuevos = 0;
  for (const m of movsCache) {
    if (!m.id || seleccion.has(m.id) || !claves.has(claveConcepto(m.tipo, m.concepto))) continue;
    seleccion.add(m.id);
    nuevos++;
  }
  pintarSeleccion();
  toast(nuevos ? `Se ${nuevos === 1 ? 'sumó 1 movimiento' : `sumaron ${nuevos} movimientos`} con el mismo concepto`
    : 'No hay más con ese concepto en lo que se ve. Elige «Todos los meses» para abarcar más.', 'info');
}

// Se vacía la selección ANTES de recargar: lo que venga después hay que
// volver a marcarlo a propósito.
function terminarAccion() {
  seleccion.clear();
  pintarSeleccion();
  cargarMovimientos();
}

async function marcarEstado(estado) {
  const aOk = estado === 'OK';
  const cambian = filasSeleccionadas().filter((m) => m.estado !== estado);
  if (!cambian.length) { toast(`Todo lo seleccionado ya está en ${estado}`, 'info'); return; }
  const yaEstaban = seleccion.size - cambian.length;
  // Con «Plata por bolsillos», marcar OK pide de qué bolsillo sale la plata de
  // todos y volver a PDT la devuelve: lo lleva js/bolsillos.js
  if (conBolsillos()) { await marcarVariosConBolsillos(estado, cambian, yaEstaban); return; }
  const pregunta = `¿${aOk ? 'Marcar como OK' : 'Devolver a PDT'} ${cuantos(cambian.length, 'movimiento', 'movimientos')}? ` +
    describir(cambian) + (yaEstaban ? ` (${yaEstaban === 1 ? 'Otro ya está' : `Otros ${yaEstaban} ya están`} en ${estado}.)` : '');
  const opciones = aOk ? { ok: `Marcar ${cambian.length} en OK`, retardo: 400 }
    : { ok: `Volver ${cambian.length} a PDT`, peligro: true, retardo: 400 };
  if (!(await confirmar(pregunta, opciones))) return;
  const r = await api('/api/movimientos/lote/editar', post({ ids: cambian.map((m) => m.id), cambios: { estado } }));
  toast(`${cuantos(r.cambiados, 'movimiento quedó', 'movimientos quedaron')} en ${estado}`);
  terminarAccion();
}

async function eliminarSeleccion() {
  const filas = filasSeleccionadas();
  // Con «Plata por bolsillos», un ingreso con el que ya se pagó algo no se puede ir
  if (conBolsillos() && impedirBorradoDeVarios(filas)) return;
  const conDesglose = filas.filter((m) => m.parciales > 0).length;
  const conPagos = conBolsillos() && filas.some((m) => (m.pagos || []).length || m.parciales > 0);
  const pregunta = `¿Eliminar ${cuantos(filas.length, 'movimiento', 'movimientos')}? ${describir(filas)}` +
    (conDesglose ? ` ${conDesglose === 1 ? 'Uno tiene' : `${conDesglose} tienen`} desglose de gastos parciales, que también se borra.` : '') +
    (conPagos ? ' La plata con la que se pagaron vuelve a sus bolsillos.' : '');
  if (!(await confirmar(pregunta, { ok: `Eliminar ${filas.length}`, peligro: true, retardo: 800 }))) return;
  const borrado = await api('/api/movimientos/lote/eliminar', post({ ids: filas.map((m) => m.id) }));
  terminarAccion();
  toast(`${cuantos(borrado.eliminados, 'movimiento eliminado', 'movimientos eliminados')}`, 'ok', {
    duracion: SEGUNDOS_PARA_DESHACER * 1000,
    accion: { texto: 'Deshacer', alPulsar: () => deshacerBaja(borrado) },
  });
}

// Se devuelve al servidor tal cual lo entregó al borrar, con su sello: solo
// así acepta restaurarlo (ver /api/movimientos/lote/eliminar en src/index.js).
async function deshacerBaja(borrado) {
  const r = await api('/api/movimientos/lote/restaurar', post({
    movimientos: borrado.movimientos, items: borrado.items, pagos: borrado.pagos, deshacer: borrado.deshacer,
  }));
  toast(`${cuantos(r.restaurados, 'movimiento restaurado', 'movimientos restaurados')}`);
  cargarMovimientos();
}

// ---- cambiar el monto o el concepto de varios: pide el valor nuevo ----
const dlgLote = $('#dlg-lote');
const formLote = $('#form-lote');
const btnLote = $('#lote-guardar');
let loteCampo = null;   // 'monto' | 'concepto'
let loteFilas = [];     // lo seleccionado al abrir: es a lo que se aplica

// El valor nuevo, o null si todavía no vale (campo vacío)
function valorDeLote() {
  if (loteCampo === 'monto') return formLote.monto.value.trim() ? numeroDinero(formLote.monto.value) : null;
  return formLote.concepto.value.trim() || null;
}

function pintarLote() {
  const valor = valorDeLote();
  const n = loteFilas.length;
  btnLote.disabled = valor === null;
  btnLote.textContent = valor === null ? 'Cambiar' : `Cambiar ${n}`;
  let efecto = '';
  if (valor !== null && loteCampo === 'monto') {
    efecto = `${n === 1 ? 'Quedará' : 'Cada uno quedará'} en ${fmt(valor)}` +
      (n > 1 ? `: hoy suman ${fmt(sumar(loteFilas))} y pasarán a sumar ${fmt(valor * n)}.` : '.');
  } else if (valor !== null) {
    efecto = `${n === 1 ? 'Pasará' : 'Los ' + n + ' pasarán'} a llamarse "${valor}".`;
  }
  $('#lote-efecto').textContent = efecto;
}

function abrirLote(campo) {
  // Con «Plata por bolsillos», el monto de un gasto ya pagado no se cambia en bloque
  if (campo === 'monto' && conBolsillos() && impedirMontoDeVarios(filasSeleccionadas())) return;
  loteCampo = campo;
  loteFilas = filasSeleccionadas();
  formLote.reset();
  $('#dlg-lote-titulo').textContent = `Cambiar el ${campo} de ${cuantos(loteFilas.length, 'movimiento', 'movimientos')}`;
  $('#lote-detalle').textContent = describir(loteFilas);
  $('#lote-campo-monto').classList.toggle('oculto', campo !== 'monto');
  $('#lote-campo-concepto').classList.toggle('oculto', campo !== 'concepto');
  pintarLote();
  dlgLote.showModal();
  formLote[campo].focus();
}

formLote.addEventListener('input', pintarLote);

formLote.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgLote.close(); return; }
  const valor = valorDeLote();
  if (valor === null) return;
  btnLote.disabled = true; // evita el doble clic mientras responde
  let r;
  try {
    r = await api('/api/movimientos/lote/editar', post({ ids: loteFilas.map((m) => m.id), cambios: { [loteCampo]: valor } }));
  } catch {
    pintarLote(); // api() ya avisó del error; se deja reintentar
    return;
  }
  dlgLote.close();
  toast(`${cuantos(r.cambiados, 'movimiento cambiado', 'movimientos cambiados')}`);
  terminarAccion();
});

const ACCIONES = {
  mismo: agregarMismoConcepto,
  ok: () => marcarEstado('OK'),
  pdt: () => marcarEstado('PDT'),
  monto: () => abrirLote('monto'),
  concepto: () => abrirLote('concepto'),
  eliminar: eliminarSeleccion,
};
barraSel.addEventListener('click', (e) => {
  const boton = e.target.closest('[data-sel]');
  if (boton && !boton.disabled && filasSeleccionadas().length) ACCIONES[boton.dataset.sel]();
});
