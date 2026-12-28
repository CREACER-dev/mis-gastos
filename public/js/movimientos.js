'use strict';
/* global CARGADORES, $, ANIOS, HOY, MESES, api, confirmar, esc, fmt, numeroDinero, ponerDinero,
   prepararRepetir, guardarRepetido, conBolsillos, cargarBolsillos, subBolsillo, bloqueBolsillos, abrirBolsillo,
   cambiarEstadoConBolsillos, impedirPorPagos, notaAlEliminar, pedirPagoAlCrear, prepararBolsilloDelAbono,
   bolsilloDelAbono, abonosCongelados, origenDelAbono */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ============================================================= MOVIMIENTOS
const chipEstado = (e) => !e ? '<span class="chip">—</span>'
  : `<span class="chip ${e === 'OK' ? 'ok' : 'pdt'}">${esc(e)}</span>`;
const iconoNota = (n) => n ? ` <span class="nota-icono" title="${esc(n)}">🗒️</span>` : '';
// En la tabla del mes el chip de estado es un botón: un clic lo pasa de PDT a OK
// o de OK a PDT, previa confirmación (ver el manejador de #mov-cards).
const hechoDe = (m) => m.tipo === 'gasto' ? 'pagado' : 'recibido';
function chipEstadoMov(m) {
  if (m.estado !== 'PDT' && m.estado !== 'OK') return m.estado ? chipEstado(m.estado) : '';
  const destino = m.estado === 'PDT' ? `OK (${hechoDe(m)})` : 'PDT (pendiente)';
  return `<button type="button" class="chip ${m.estado === 'OK' ? 'ok' : 'pdt'} chip-accion" data-accion="estado"
    title="Pasar a ${destino} — pide confirmación">${m.estado}</button>`;
}

let movsCache = [];

function filaMov(m) {
  if (m.virtual) {
    return `<div class="mov-item fila-auto">
      <span class="m-concepto"><span class="m-concepto-txt">🛵 ${esc(m.concepto)}${iconoNota(m.nota)}</span>${subBolsillo(m)}</span>
      <span class="m-monto ${m.monto < 0 ? 'negativo' : ''}">${fmt(m.monto)}</span>
      <span class="chip auto" title="Se calcula solo desde la pestaña Mensajería; no se edita aquí">AUTO</span>
    </div>`;
  }
  const esGasto = m.tipo === 'gasto';
  const parciales = m.parciales || 0;
  const gastado = m.gastado || 0;
  const disponible = m.monto - gastado;
  const desglose = esGasto && parciales
    ? `<span class="m-desglose ${disponible < 0 ? 'negativo' : ''}" data-accion="parciales"
        title="Gastado ${fmt(gastado)} de ${fmt(m.monto)} — clic para ver el desglose">${
        disponible < 0 ? `excedido ${fmt(-disponible)}` : `queda ${fmt(disponible)}`} · gastado ${fmt(gastado)}</span>`
    : '';
  const btnParciales = esGasto
    ? `<button data-accion="parciales" title="Desglose / gastos parciales">📋${
        parciales ? `<span class="mini-badge">${parciales}</span>` : ''}</button>`
    : '';
  // La casilla solo se ve en el modo «Seleccionar» (js/seleccion.js)
  return `<div class="mov-item" data-id="${m.id}">
    <input type="checkbox" class="m-sel" aria-label="Seleccionar ${esc(m.concepto)}">
    <span class="m-concepto"><span class="m-concepto-txt">${esc(m.concepto)}${iconoNota(m.nota)}</span>${desglose}${subBolsillo(m)}</span>
    <span class="m-monto">${fmt(m.monto)}</span>
    <span class="m-acciones">
      ${btnParciales}
      <button data-accion="editar" title="Editar">✏️</button>
      <button data-accion="eliminar" title="Eliminar">🗑️</button>
    </span>
    <span class="m-estado">${chipEstadoMov(m)}</span>
  </div>`;
}

// `pie` es lo que va bajo el total: con «Plata por bolsillos», el bloque de lo
// recibido, lo usado y lo disponible de ese mes (js/bolsillos.js)
function columnaMov(clase, icono, titulo, items, pie = '') {
  const total = items.reduce((s, m) => s + m.monto, 0);
  return `<div class="mov-col ${clase}">
    <h4>${icono} ${titulo}</h4>
    ${items.length ? items.map(filaMov).join('') : `<div class="mov-vacio-col">Sin ${titulo.toLowerCase()}</div>`}
    <div class="mov-col-sub"><span>Total</span><span>${fmt(total)}</span></div>
    ${pie}
  </div>`;
}

// Si se cambian los filtros seguido, una respuesta vieja puede llegar después
// de la nueva: solo pinta la última que se pidió.
let turnoMovimientos = 0;

async function cargarMovimientos() {
  const turno = ++turnoMovimientos;
  const anio = $('#mov-anio').value;
  const mes = $('#mov-mes').value;
  const tipo = $('#mov-tipo').value;
  const p = new URLSearchParams();
  if (anio) p.set('anio', anio);
  if (mes) p.set('mes', mes);
  if (tipo) p.set('tipo', tipo);
  if ($('#mov-busqueda').value.trim()) p.set('q', $('#mov-busqueda').value.trim());
  // Con «Plata por bolsillos» se piden a la vez los bolsillos: de ellos salen
  // el "queda…" de cada ingreso y el bloque de cada mes
  const [filas] = await Promise.all([api('/api/movimientos?' + p), conBolsillos() ? cargarBolsillos() : null]);
  if (turno !== turnoMovimientos) return;
  movsCache = filas;

  // Agrupar por mes (clave anio*100+mes), del más reciente al más antiguo
  const grupos = new Map();
  for (const m of filas) {
    const clave = m.anio * 100 + m.mes;
    (grupos.get(clave) || grupos.set(clave, []).get(clave)).push(m);
  }
  const mostrarIng = tipo !== 'gasto';
  const mostrarGas = tipo !== 'ingreso';
  const cont = $('#mov-cards');
  if (!filas.length) {
    cont.innerHTML = '<div class="mes-card"><div class="vacio">Sin movimientos con estos filtros</div></div>';
  } else {
    cont.innerHTML = [...grupos.keys()].sort((a, b) => b - a).map((clave) => {
      const items = grupos.get(clave);
      const a = Math.floor(clave / 100);
      const mm = clave % 100;
      const ingresos = items.filter((x) => x.tipo === 'ingreso');
      const gastos = items.filter((x) => x.tipo === 'gasto');
      const neto = ingresos.reduce((s, x) => s + x.monto, 0) - gastos.reduce((s, x) => s + x.monto, 0);
      const cols = (mostrarIng ? columnaMov('mov-col-ingresos', '💰', 'Ingresos', ingresos, bloqueBolsillos(a, mm, ingresos)) : '') +
                   (mostrarGas ? columnaMov('mov-col-gastos', '💸', 'Gastos', gastos) : '');
      return `<div class="mes-card">
        <div class="mes-card-cab">
          <h3>${MESES[mm - 1]} ${a}</h3>
          <button type="button" class="enlace m-sel-mes">Seleccionar el mes</button>
          <span class="mes-neto ${neto >= 0 ? 'positivo' : 'negativo'}">Neto ${fmt(neto)}</span>
        </div>
        <div class="mes-cols ${mostrarIng && mostrarGas ? '' : 'una'}">${cols}</div>
      </div>`;
    }).join('');
  }

  // Totales del lateral (todo lo mostrado)
  const totIng = filas.filter((m) => m.tipo === 'ingreso').reduce((s, m) => s + m.monto, 0);
  const totGas = filas.filter((m) => m.tipo === 'gasto').reduce((s, m) => s + m.monto, 0);
  const totPdt = filas.filter((m) => m.tipo === 'gasto' && m.estado === 'PDT').reduce((s, m) => s + m.monto, 0);
  const balance = totIng - totGas;
  const contexto = mes ? `${MESES[+mes - 1]} ${anio}` : `Año ${anio || '—'}`;
  $('#mov-totales').innerHTML = `<div class="totales-panel">
    <h3>Totales · ${contexto}</h3>
    ${mostrarIng ? `<div class="totales-linea"><span class="etiqueta">💰 Ingresos</span><span class="valor positivo">${fmt(totIng)}</span></div>` : ''}
    ${mostrarGas ? `<div class="totales-linea"><span class="etiqueta">💸 Gastos</span><span class="valor">${fmt(totGas)}</span></div>` : ''}
    ${mostrarGas && totPdt ? `<div class="totales-linea"><span class="etiqueta">⏳ Pendiente por pagar</span><span class="valor negativo">${fmt(totPdt)}</span></div>` : ''}
    ${mostrarIng && mostrarGas ? `<div class="totales-linea balance"><span class="etiqueta">Balance</span><span class="valor ${balance >= 0 ? 'positivo' : 'negativo'}">${balance >= 0 ? '▲' : '▼'} ${fmt(balance)}</span></div>` : ''}
  </div>`;
}

['#mov-anio', '#mov-mes', '#mov-tipo'].forEach((s) => $(s).addEventListener('change', cargarMovimientos));
let tempBusqueda;
$('#mov-busqueda').addEventListener('input', () => {
  clearTimeout(tempBusqueda);
  tempBusqueda = setTimeout(cargarMovimientos, 300);
});

const dlgMov = $('#dlg-mov');
let movEditando = null;

// Con «Plata por bolsillos», el estado de algo que ya existe solo se cambia
// desde la tabla (ahí se pregunta de dónde salió la plata): en el formulario de
// edición queda a la vista pero apagado.
function fijarEstadoDelFormulario(fijo) {
  const estado = $('#form-mov').estado;
  estado.disabled = fijo;
  estado.title = fijo ? 'El estado se cambia desde la tabla del mes, tocando OK o PDT en la fila' : '';
}

$('#btn-nuevo-mov').addEventListener('click', () => {
  movEditando = null;
  $('#dlg-mov-titulo').textContent = 'Nuevo movimiento';
  const f = $('#form-mov');
  fijarEstadoDelFormulario(false);
  f.reset(); // el estado vuelve a PDT, su primera opción: lo nuevo nace pendiente
  f.anio.value = $('#mov-anio').value || ANIOS[0];
  f.mes.value = $('#mov-mes').value || String(HOY.getMonth() + 1);
  prepararRepetir(true); // al crear se puede repetir en varios meses (js/masivo.js)
  dlgMov.showModal();
});

$('#mov-cards').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-accion]');
  if (!btn) return;
  // "queda…" bajo un ingreso recibido (también en la fila AUTO, que no tiene id):
  // abre lo que se ha pagado con esa plata (js/bolsillos.js)
  if (btn.dataset.accion === 'bolsillo') { abrirBolsillo(btn.dataset.origen, +btn.dataset.origenId); return; }
  const id = parseInt(btn.closest('.mov-item').dataset.id, 10);
  const fila = movsCache.find((m) => m.id === id);
  if (!fila) return;
  if (btn.dataset.accion === 'parciales') { abrirParciales(fila); return; }
  if (btn.dataset.accion === 'estado') {
    // Con «Plata por bolsillos», pasar a OK o volver a PDT mueve plata: lo lleva su propio código
    if (conBolsillos()) { await cambiarEstadoConBolsillos(fila); return; }
    // La confirmación es la defensa contra los clics por error: nombra el
    // movimiento, su mes y su monto (el mismo concepto se repite cada mes) y el
    // botón de aceptar tarda un instante en activarse. Los dos sentidos se
    // preguntan distinto, y devolver a PDT va en rojo: marcando varios seguidos
    // es fácil aceptar de corrido el que no era.
    const aOk = fila.estado === 'PDT';
    const cual = `"${fila.concepto}" de ${MESES[fila.mes - 1]} ${fila.anio} (${fmt(fila.monto)})`;
    const pregunta = aOk ? `¿Marcar ${cual} como OK (${hechoDe(fila)})?` : `¿Devolver ${cual} a PDT (pendiente)?`;
    const opciones = aOk ? { ok: 'Marcar OK', retardo: 400 } : { ok: 'Volver a PDT', peligro: true, retardo: 400 };
    if (await confirmar(pregunta, opciones)) {
      await api(`/api/movimientos/${id}/estado`, {
        method: 'PUT', body: JSON.stringify({ estado: aOk ? 'OK' : 'PDT' }),
      });
      cargarMovimientos();
    }
    return;
  }
  if (btn.dataset.accion === 'eliminar') {
    // Un ingreso con el que ya se pagó algo no se puede eliminar: se muestra con qué
    if (conBolsillos() && (await impedirPorPagos(fila, 'eliminar'))) return;
    const nota = conBolsillos() ? notaAlEliminar(fila) : '';
    if (await confirmar(`¿Eliminar "${fila.concepto}" (${fmt(fila.monto)})?${nota}`, { peligro: true, ok: 'Eliminar' })) {
      await api('/api/movimientos/' + id, { method: 'DELETE' });
      cargarMovimientos();
    }
    return;
  }
  movEditando = id;
  $('#dlg-mov-titulo').textContent = 'Editar movimiento';
  const f = $('#form-mov');
  f.anio.value = fila.anio; f.mes.value = fila.mes; f.tipo.value = fila.tipo;
  f.estado.value = fila.estado || 'PDT'; f.concepto.value = fila.concepto;
  ponerDinero(f.monto, fila.monto); f.nota.value = fila.nota || '';
  fijarEstadoDelFormulario(conBolsillos());
  prepararRepetir(false);
  dlgMov.showModal();
});

$('#form-mov').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgMov.close(); return; }
  if (!e.target.reportValidity()) return;
  const f = e.target;
  const datos = {
    anio: +f.anio.value, mes: +f.mes.value, tipo: f.tipo.value, monto: numeroDinero(f.monto.value),
    concepto: f.concepto.value, estado: f.estado.value, nota: f.nota.value || null,
  };
  if (movEditando) await api('/api/movimientos/' + movEditando, { method: 'PUT', body: JSON.stringify(datos) });
  else if (f.repetir.checked) { if (!(await guardarRepetido(datos))) return; }
  else {
    // Con «Plata por bolsillos», un gasto que nace pagado tiene que decir de dónde salió
    if (conBolsillos() && !(await pedirPagoAlCrear(datos))) return;
    await api('/api/movimientos', { method: 'POST', body: JSON.stringify(datos) });
  }
  dlgMov.close();
  cargarMovimientos();
});

// ---- gastos parciales: ventana de presupuesto (Dispuesto / Gastado / Disponible)
const dlgParciales = $('#dlg-parciales');
const dlgParcial = $('#dlg-parcial');
let movActual = null;         // el gasto cuyo desglose se está viendo
let parcialesActuales = [];
let parcialEditando = null;
let volverAParciales = false;

async function abrirParciales(mov) {
  movActual = mov;
  // con «Plata por bolsillos» hacen falta además los bolsillos, para decir de cuál salió cada abono
  [parcialesActuales] = await Promise.all([
    api(`/api/movimientos/${mov.id}/items`), conBolsillos() ? cargarBolsillos() : null]);
  renderParciales();
  if (!dlgParciales.open) dlgParciales.showModal();
}

function renderParciales() {
  const mov = movActual;
  const gastado = parcialesActuales.reduce((s, x) => s + x.monto, 0);
  const disponible = mov.monto - gastado;
  const excedido = disponible < 0;
  const pct = mov.monto > 0 ? Math.min(100, (gastado / mov.monto) * 100) : (gastado > 0 ? 100 : 0);
  $('#dlg-parciales-titulo').textContent = `${mov.concepto} — ${MESES[mov.mes - 1]} ${mov.anio}`;
  $('#dlg-parciales-resumen').innerHTML = `
    <div class="pres-linea"><span>Dispuesto para el mes</span><b>${fmt(mov.monto)}</b></div>
    <div class="pres-linea"><span>Gastado hasta ahora</span><b>${fmt(gastado)}</b></div>
    <div class="pres-linea destacada ${excedido ? 'negativo' : 'positivo'}">
      <span>${excedido ? 'Te pasaste por' : 'Disponible'}</span><b>${fmt(Math.abs(disponible))}</b></div>
    <div class="barra"><div class="barra-fill ${excedido ? 'excedido' : ''}" style="width:${pct}%"></div></div>`;
  // Con «Plata por bolsillos», cada abono dice de qué bolsillo salió, y mientras
  // el gasto está en OK no se tocan (js/bolsillos.js)
  const bolsillos = conBolsillos();
  const fijos = bolsillos && abonosCongelados(mov);
  $('#dlg-parciales-aviso').textContent = fijos
    ? 'Este gasto ya está en OK: para cambiar sus abonos, devuélvelo primero a PDT.' : '';
  $('#dlg-parciales-aviso').classList.toggle('oculto', !fijos);
  $('#btn-parciales-agregar').classList.toggle('oculto', fijos);
  $('#dlg-parciales-lista').innerHTML = parcialesActuales.length
    ? parcialesActuales.map((x) => `
        <div class="detalle-fila${fijos ? ' fija' : ''}" data-id="${x.id}" ${fijos ? '' : 'title="Clic para editar"'}>
          <span class="detalle-monto">${fmt(x.monto)}</span>
          <span class="detalle-concepto">${esc(x.concepto || '—')}${
            x.fecha ? ` · ${new Date(x.fecha + 'T00:00:00').toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })}` : ''}${
            bolsillos ? origenDelAbono(x) : ''}</span>
          ${fijos ? '' : `<button class="pill-x" data-id="${x.id}" title="Quitar este gasto">×</button>`}
        </div>`).join('')
    : '<div class="mov-vacio-col">Aún no hay gastos registrados. Agrega el primero con el botón de abajo.</div>';
}

async function refrescarParciales() {
  parcialesActuales = await api(`/api/movimientos/${movActual.id}/items`);
  renderParciales();
  cargarMovimientos(); // actualiza el desglose en las cards, en segundo plano
}

$('#dlg-parciales-lista').addEventListener('click', async (e) => {
  if (conBolsillos() && abonosCongelados(movActual)) return; // en OK los abonos no se tocan
  const equis = e.target.closest('.pill-x');
  if (equis) {
    const it = parcialesActuales.find((x) => x.id === +equis.dataset.id);
    if (it && await confirmar(`¿Quitar ${fmt(it.monto)}${it.concepto ? ` (${it.concepto})` : ''}?`, { peligro: true, ok: 'Quitar' })) {
      await api('/api/movimientos/items/' + it.id, { method: 'DELETE' });
      await refrescarParciales();
    }
    return;
  }
  const fila = e.target.closest('.detalle-fila');
  if (fila) {
    const it = parcialesActuales.find((x) => x.id === +fila.dataset.id);
    if (it) { dlgParciales.close(); volverAParciales = true; abrirParcialForm(it); }
  }
});

$('#btn-parciales-cerrar').addEventListener('click', () => dlgParciales.close());
$('#btn-parciales-agregar').addEventListener('click', () => {
  dlgParciales.close();
  volverAParciales = true;
  abrirParcialForm(null);
});

function abrirParcialForm(item) {
  parcialEditando = item ? item.id : null;
  $('#dlg-parcial-titulo').textContent = (item ? 'Editar' : 'Agregar') + ' gasto de ' + movActual.concepto;
  const f = $('#form-parcial');
  f.reset();
  const mm = String(movActual.mes).padStart(2, '0');
  const hoyMismoMes = HOY.getFullYear() === movActual.anio && HOY.getMonth() + 1 === movActual.mes;
  f.fecha.value = (item && item.fecha) ||
    `${movActual.anio}-${mm}-${hoyMismoMes ? String(HOY.getDate()).padStart(2, '0') : '01'}`;
  if (item) { ponerDinero(f.monto, item.monto); f.concepto.value = item.concepto || ''; }
  prepararBolsilloDelAbono(item); // «¿De dónde salió la plata?»: solo se ve con «Plata por bolsillos»
  dlgParcial.showModal();
}

dlgParcial.addEventListener('close', () => {
  if (!volverAParciales) return;
  volverAParciales = false;
  abrirParciales(movActual);
});

$('#form-parcial').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgParcial.close(); return; }
  if (!e.target.reportValidity()) return;
  const f = e.target;
  const datos = { fecha: f.fecha.value || null, concepto: f.concepto.value || null, monto: numeroDinero(f.monto.value),
    ...bolsilloDelAbono() };
  if (parcialEditando) await api('/api/movimientos/items/' + parcialEditando, { method: 'PUT', body: JSON.stringify(datos) });
  else await api(`/api/movimientos/${movActual.id}/items`, { method: 'POST', body: JSON.stringify(datos) });
  cargarMovimientos();
  dlgParcial.close();
});

// Cada módulo se apunta solo en el registro de core.js: así el despachador de
// pestañas no tiene que conocerlos de antemano.
CARGADORES.movimientos = cargarMovimientos;
