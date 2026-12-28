'use strict';
/* global CARGADORES, $, HOY, MESES, api, confirmar, esc, fmt, toast, numeroDinero, ponerDinero, formatoMiles, formatearEnVivo,
   conBolsillos, cargarBolsillos, tarjetaDisponible, pintarArqueoConBolsillos */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ============================================================= MENSAJERÍA
// Calendario mensual: cada día tiene tres categorías con registros individuales
const CATS = [
  { tipo: 'ingreso', icono: '💰', nombre: 'Ingresos' },
  { tipo: 'moto', icono: '🛵', nombre: 'Gastos vehículo' },
  { tipo: 'otros', icono: '🧾', nombre: 'Otros gastos' },
];
const DIAS_SEM = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
let itemsMes = [];

async function cargarMensajeria() {
  const anio = +$('#men-anio').value;
  const mes = +$('#men-mes').value;
  // Con «Plata por bolsillos» se piden a la vez los bolsillos: el neto del mes es
  // uno de ellos, y de ahí salen la tarjeta «Disponible» y el cuadro de abajo
  [itemsMes] = await Promise.all([
    api(`/api/mensajeria?anio=${anio}&mes=${mes}`), conBolsillos() ? cargarBolsillos() : null]);
  const porFecha = {};
  for (const it of itemsMes) (porFecha[it.fecha] = porFecha[it.fecha] || []).push(it);

  const primerDia = new Date(anio, mes - 1, 1).getDay(); // 0 = domingo
  const numDias = new Date(anio, mes, 0).getDate();
  const hoyStr = `${HOY.getFullYear()}-${String(HOY.getMonth() + 1).padStart(2, '0')}-${String(HOY.getDate()).padStart(2, '0')}`;
  const festivos = festivosDe(anio);

  let html = DIAS_SEM.map((d) => `<div class="cal-cab">${d}</div>`).join('');
  for (let i = 0; i < primerDia; i++) html += '<div class="cal-vacio"></div>';
  for (let d = 1; d <= numDias; d++) {
    const fecha = `${anio}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const delDia = porFecha[fecha] || [];
    const festivo = festivos.get(fecha);
    const esHoy = fecha === hoyStr;
    html += `<div class="cal-dia${esHoy ? ' hoy' : ''}${festivo ? ' festivo' : ''}">
      <div class="cal-num">${d}${esHoy ? '<span class="hoy-badge">Hoy</span>' : ''}${festivo ? `<span class="festivo-nombre"
        title="Festivo: ${esc(festivo)}">🎉 ${esc(festivo)}</span>` : ''}</div>` +
      CATS.map((c) => {
        const its = delDia.filter((x) => x.tipo === c.tipo);
        const subtotal = its.reduce((s, x) => s + x.monto, 0);
        return `<div class="cal-cat cat-${c.tipo}">
          <span class="cat-icono" title="${c.nombre}">${c.icono}</span>
          ${its.length ? `<button class="cat-total" data-fecha="${fecha}" data-tipo="${c.tipo}"
            title="${its.length} registro(s) de ${c.nombre.toLowerCase()} — clic para ver el detalle">
            <span>${fmt(subtotal)}</span>${its.length > 1 ? `<span class="cat-conteo">${its.length}</span>` : ''}
          </button>` : '<span class="cat-hueco"></span>'}
          <button class="btn-mas" data-fecha="${fecha}" data-tipo="${c.tipo}"
            title="Agregar ${c.nombre.toLowerCase()} — día ${d}">+</button>
        </div>`;
      }).join('') +
      '</div>';
  }
  $('#calendario').innerHTML = html;

  const tot = (tipo) => itemsMes.filter((x) => x.tipo === tipo).reduce((s, x) => s + x.monto, 0);
  const ti = tot('ingreso');
  const tm = tot('moto');
  const to = tot('otros');
  const neto = ti - tm - to;
  $('#men-totales').innerHTML = `
    <div class="tarjeta"><div class="etiqueta">💰 Total ingreso</div>
      <div class="valor">${fmt(ti)}</div></div>
    <div class="tarjeta"><div class="etiqueta">🛵 Total gastos vehículo</div>
      <div class="valor">${fmt(tm)}</div></div>
    <div class="tarjeta"><div class="etiqueta">🧾 Total otros gastos</div>
      <div class="valor">${fmt(to)}</div></div>
    <div class="tarjeta"><div class="etiqueta">Ingreso neto</div>
      <div class="valor ${neto >= 0 ? 'positivo' : 'negativo'}">${fmt(neto)}</div>
      <div class="detalle">Total ingreso − gastos vehículo − otros gastos</div></div>${
    conBolsillos() ? tarjetaDisponible(anio, mes, neto) : ''}`;

  // Arqueo: el neto de este mes es contra lo que se concilia el total en mano
  netoMensajeriaMes = neto;
  mesArqueo = mes;
  if (!franjasCargadas) { franjasCargadas = true; cargarFranjas(); } else { renderArqueo(); }

  // Meta: se apoya en el balance del mes (ingresos − gastos de Movimientos,
  // donde el neto de mensajería ya viene sumado)
  cargarBalanceMeta(anio, mes);
}

async function cargarBalanceMeta(anio, mes) {
  const filas = await api(`/api/movimientos?anio=${anio}&mes=${mes}`);
  const ing = filas.filter((m) => m.tipo === 'ingreso').reduce((s, m) => s + m.monto, 0);
  const gas = filas.filter((m) => m.tipo === 'gasto').reduce((s, m) => s + m.monto, 0);
  balanceMesMeta = ing - gas;
  renderMeta();
}

['#men-anio', '#men-mes'].forEach((s) => $(s).addEventListener('change', cargarMensajeria));

// ---- meta del mes: cuánto hay que hacer al día para cerrar el mes en cero ----
// El MODO de trabajo decide qué días cuentan para repartir el faltante:
//   todos  → los días de diario y los de finde/festivo (estos rinden "factor" veces más)
//   semana → solo lunes a viernes que no sean festivo
//   finde  → solo sábados, domingos y festivos
const MODOS = ['todos', 'semana', 'finde'];
let AJUSTES = { gasolina_dia: 0, factor_finde: 2, modo_trabajo: 'todos' };
let balanceMesMeta = 0; // balance del mes visible (ingresos − gastos), del resumen

async function cargarAjustes() {
  const a = await api('/api/ajustes');
  AJUSTES.gasolina_dia = +a.gasolina_dia || 0;
  AJUSTES.factor_finde = +a.factor_finde || 2;
  AJUSTES.modo_trabajo = MODOS.includes(a.modo_trabajo) ? a.modo_trabajo : 'todos';
  ponerDinero($('#meta-gasolina'), AJUSTES.gasolina_dia);
  $('#meta-factor').value = String(AJUSTES.factor_finde);
  $('#meta-modo').value = AJUSTES.modo_trabajo;
  aplicarModoMeta();
}

// El factor solo tiene sentido cuando se trabajan los dos tipos de día: si solo
// se sale entre semana (o solo en finde) no hay nada que comparar.
function aplicarModoMeta() {
  $('#campo-meta-factor').classList.toggle('oculto', AJUSTES.modo_trabajo !== 'todos');
}

async function guardarAjustes() {
  await api('/api/ajustes', { method: 'PUT', body: JSON.stringify(AJUSTES) });
}

function renderMeta() {
  const anio = +$('#men-anio').value;
  const mes = +$('#men-mes').value;
  const cont = $('#meta-resultado');
  const esMesActual = anio === HOY.getFullYear() && mes === HOY.getMonth() + 1;

  // Solo tiene sentido planear el mes en curso (o uno futuro, desde el día 1)
  const enElPasado = anio * 100 + mes < HOY.getFullYear() * 100 + (HOY.getMonth() + 1);
  if (enElPasado) {
    cont.innerHTML = `<p class="meta-nota">Este mes ya pasó. Elige el mes actual para ver
      cuánto necesitas hacer por día.</p>`;
    return;
  }

  const faltante = -balanceMesMeta; // balance negativo ⇒ falta plata
  if (faltante <= 0) {
    cont.innerHTML = `<div class="meta-hoy cumplida">
      <div class="etiqueta">Meta del mes</div>
      <div class="valor">✓ Ya está cubierto</div>
      <div class="detalle">El balance de ${MESES[mes - 1]} está en positivo (${fmt(balanceMesMeta)}).
        Lo que hagas en mensajería suma de más.</div></div>`;
    return;
  }

  // Días que faltan (hoy incluido si es el mes en curso), separados en dos grupos
  const modo = AJUSTES.modo_trabajo;
  const trabajaSemana = modo === 'todos' || modo === 'semana';
  const trabajaFinde = modo === 'todos' || modo === 'finde';
  const diasMes = new Date(anio, mes, 0).getDate();
  const desde = esMesActual ? HOY.getDate() : 1;
  const festivos = festivosDe(anio);
  const fechaDe = (d) => `${anio}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const esFinde = (d) => {
    const dow = new Date(anio, mes - 1, d).getDay();
    return dow === 0 || dow === 6 || festivos.has(fechaDe(d));
  };

  let nSemana = 0;
  let nFinde = 0;
  let proximoDia = null; // primer día de trabajo por delante, para cuando hoy se descansa
  for (let d = desde; d <= diasMes; d++) {
    const finde = esFinde(d);
    if (finde && !trabajaFinde) continue;
    if (!finde && !trabajaSemana) continue;
    if (finde) nFinde++; else nSemana++;
    if (proximoDia === null && d > HOY.getDate()) proximoDia = d;
  }
  const totalDias = nSemana + nFinde;
  if (!totalDias) {
    const queDias = modo === 'finde' ? 'fines de semana ni festivos' : 'días entre semana';
    cont.innerHTML = `<p class="meta-nota">Ya no quedan ${modo === 'todos' ? 'días' : queDias}
      en ${MESES[mes - 1]}${modo === 'todos' ? '' : ' con el horario que tienes puesto'}.</p>`;
    return;
  }

  // El día de finde/festivo rinde "factor" veces lo de un día entre semana.
  // Repartimos el faltante en "porciones": semana = 1, finde = factor.
  // Si solo se trabaja un tipo de día, el factor no interviene: todos los días
  // valen lo mismo y el reparto es a partes iguales.
  const factor = modo === 'todos' ? AJUSTES.factor_finde : 1;
  const porciones = nSemana + nFinde * factor;
  const netoSemana = porciones ? faltante / porciones : 0;
  const netoFinde = netoSemana * factor;
  // Para quedarse con el neto hay que facturar además la gasolina del día
  const gas = AJUSTES.gasolina_dia;
  const metaSemana = netoSemana + gas;
  const metaFinde = netoFinde + gas;

  // Meta de hoy (si el mes es el actual)
  let bloqueHoy = '';
  if (esMesActual) {
    const hoyFecha = fechaDe(HOY.getDate());
    const hoyEsFinde = esFinde(HOY.getDate());
    const hoySeTrabaja = hoyEsFinde ? trabajaFinde : trabajaSemana;

    if (!hoySeTrabaja) {
      // Día de descanso según el horario elegido: en vez de exigir una meta que
      // no toca, se dice cuándo es el próximo turno y cuánto toca ese día.
      const metaProx = proximoDia !== null && esFinde(proximoDia) ? metaFinde : metaSemana;
      bloqueHoy = `<div class="meta-hoy descanso">
        <div class="etiqueta">Hoy ${hoyEsFinde ? 'es finde o festivo' : 'es entre semana'}</div>
        <div class="valor">Hoy descansas</div>
        <div class="detalle">${proximoDia !== null
          ? `Tu próximo día de trabajo es el ${proximoDia} de ${MESES[mes - 1].toLowerCase()}: ${fmt(metaProx)}.`
          : `No quedan más días de trabajo en ${MESES[mes - 1].toLowerCase()}.`}</div></div>`;
    } else {
      const metaHoy = hoyEsFinde ? metaFinde : metaSemana;
      // ¿Cuánto lleva hecho hoy? (ingresos de mensajería de hoy)
      const hechoHoy = itemsMes
        .filter((x) => x.fecha === hoyFecha && x.tipo === 'ingreso')
        .reduce((s, x) => s + x.monto, 0);
      const falta = metaHoy - hechoHoy;
      const listo = falta <= 0;
      const cual = modo === 'todos' ? (hoyEsFinde ? ' (finde o festivo)' : ' (entre semana)') : '';
      bloqueHoy = `<div class="meta-hoy ${listo ? 'cumplida' : ''}">
        <div class="etiqueta">Hoy${cual} necesitas hacer</div>
        <div class="valor">${listo ? '✓ ¡Meta de hoy lista!' : fmt(falta)}</div>
        <div class="detalle">${listo
          ? `Llevas ${fmt(hechoHoy)} de ${fmt(metaHoy)}.`
          : `Meta del día ${fmt(metaHoy)} · llevas ${fmt(hechoHoy)}`}</div></div>`;
    }
  }

  // Solo se listan los tipos de día que de verdad se trabajan: enseñar una meta
  // para días que se descansan confundiría más que ayudar.
  const filaDia = (icono, titulo, n, monto) => `
      <div class="meta-dia">
        <span class="tipo">${icono} ${titulo} <small>${n} día${n === 1 ? '' : 's'} por delante</small></span>
        <span class="monto">${fmt(monto)}</span>
      </div>`;
  const filas = (trabajaSemana ? filaDia('🗓️', 'Entre semana', nSemana, metaSemana) : '') +
                (trabajaFinde ? filaDia('🌟', 'Fines de semana y festivos', nFinde, metaFinde) : '');

  const comoTrabajo = modo === 'semana' ? ' de trabajo (solo entre semana)'
    : modo === 'finde' ? ' de trabajo (solo fines de semana y festivos)'
      : '';
  cont.innerHTML = bloqueHoy + `<div class="meta-dias">${filas}</div>
    <p class="meta-nota">Faltan ${fmt(faltante)} para cerrar ${MESES[mes - 1]} en cero, repartidos en
      ${totalDias} día${totalDias === 1 ? '' : 's'}${comoTrabajo}${gas ? `. Cada meta ya incluye los ${fmt(gas)} de gasolina` : ''}.</p>`;
}

$('#meta-gasolina').addEventListener('input', (e) => {
  AJUSTES.gasolina_dia = numeroDinero(e.target.value);
  renderMeta();
});
$('#meta-gasolina').addEventListener('change', guardarAjustes);
$('#meta-factor').addEventListener('change', (e) => {
  AJUSTES.factor_finde = +e.target.value || 2;
  renderMeta();
  guardarAjustes();
});
$('#meta-modo').addEventListener('change', (e) => {
  AJUSTES.modo_trabajo = MODOS.includes(e.target.value) ? e.target.value : 'todos';
  aplicarModoMeta();
  renderMeta();
  guardarAjustes();
});

// ---- arqueo: ¿dónde tengo la plata? (franjas globales vs neto del mes) ----
let franjasCache = [];
let franjasCargadas = false;
let netoMensajeriaMes = 0;
let mesArqueo = 1;
const SUGERIDAS = ['Billetera Uber', 'Billetera Didi', 'Cuenta Nequi', 'Cuenta Daviplata', 'Efectivo'];

async function cargarFranjas() {
  franjasCache = await api('/api/franjas');
  renderArqueo();
}

function renderArqueo() {
  const cont = $('#arqueo-franjas');
  if (!franjasCache.length) {
    cont.innerHTML = `<div class="arqueo-vacio">Aún no tienes franjas.
      <button class="secundario" id="btn-franjas-sugeridas">Usar las sugeridas (Uber, Didi, Nequi, Daviplata, Efectivo)</button></div>`;
  } else {
    cont.innerHTML = franjasCache.map((f) => `
      <div class="franja" data-id="${f.id}">
        <input class="franja-nombre" type="text" value="${esc(f.nombre)}" maxlength="40"
          size="${Math.max(6, f.nombre.length)}" title="Toca para cambiarle el nombre"
          aria-label="Nombre de la franja">
        <input class="franja-monto" type="text" inputmode="numeric" value="${formatoMiles(f.monto)}"
          aria-label="Monto de ${esc(f.nombre)}">
        <button class="franja-x" title="Quitar franja">×</button>
      </div>`).join('');
  }
  renderResumenArqueo();
}

const ARQUEO_CONTRA_EL_MES = 'Cuánto tienes en cada lugar, comparado con lo trabajado este mes.';
const ARQUEO_CONTRA_BOLSILLOS = 'Cuánto tienes en cada lugar, comparado con lo que debería quedarte en tus bolsillos.';

function renderResumenArqueo() {
  // Con «Plata por bolsillos» el cuadro compara contra lo que queda en todos los
  // bolsillos, no contra el neto completo del mes (js/bolsillos.js)
  $('#arqueo-sub').textContent = conBolsillos() ? ARQUEO_CONTRA_BOLSILLOS : ARQUEO_CONTRA_EL_MES;
  if (conBolsillos()) { pintarArqueoConBolsillos(); return; }
  const total = franjasCache.reduce((s, f) => s + f.monto, 0);
  const desc = total - netoMensajeriaMes;
  let filaEstado;
  if (Math.abs(desc) < 0.5) {
    filaEstado = `<div class="totales-linea balance"><span class="etiqueta">Estado</span>
      <span class="valor positivo">✓ Todo cuadra</span></div>`;
  } else if (desc > 0) {
    filaEstado = `<div class="totales-linea balance"><span class="etiqueta">Te sobra</span>
      <span class="valor valor-sobra">${fmt(desc)}</span></div>
      <p class="arqueo-nota">Tienes más de lo esperado — quizás entró algo que no registraste.</p>`;
  } else {
    filaEstado = `<div class="totales-linea balance"><span class="etiqueta">Te falta</span>
      <span class="valor negativo">${fmt(-desc)}</span></div>
      <p class="arqueo-nota">Revisa si hay un gasto del mes sin registrar.</p>`;
  }
  $('#arqueo-resumen').innerHTML = `
    <div class="totales-linea"><span class="etiqueta">Total en mano</span><span class="valor">${fmt(total)}</span></div>
    <div class="totales-linea"><span class="etiqueta">Neto de ${MESES[mesArqueo - 1].toLowerCase()}</span><span class="valor">${fmt(netoMensajeriaMes)}</span></div>
    ${filaEstado}`;
}

$('#arqueo-franjas').addEventListener('input', (e) => {
  if (!e.target.classList.contains('franja-monto')) return;
  formatearEnVivo(e.target);
  const f = franjasCache.find((x) => x.id === +e.target.closest('.franja').dataset.id);
  if (!f) return;
  f.monto = numeroDinero(e.target.value);
  renderResumenArqueo(); // recálculo en vivo mientras teclea
});

$('#arqueo-franjas').addEventListener('change', async (e) => {
  const esMonto = e.target.classList.contains('franja-monto');
  const esNombre = e.target.classList.contains('franja-nombre');
  if (!esMonto && !esNombre) return;
  const f = franjasCache.find((x) => x.id === +e.target.closest('.franja').dataset.id);
  if (!f) return;
  if (esNombre) {
    const nuevo = e.target.value.trim();
    if (!nuevo) { // un nombre vacío dejaría la franja sin identificar
      e.target.value = f.nombre;
      toast('La franja necesita un nombre', 'error');
      return;
    }
    f.nombre = nuevo;
    e.target.size = Math.max(6, nuevo.length);
    e.target.closest('.franja').querySelector('.franja-monto')
      .setAttribute('aria-label', 'Monto de ' + nuevo);
  }
  await api('/api/franjas/' + f.id, { method: 'PUT', body: JSON.stringify({ nombre: f.nombre, monto: f.monto }) });
});

// Enter confirma el nombre sin tener que salir del campo
$('#arqueo-franjas').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.classList.contains('franja-nombre')) {
    e.preventDefault();
    e.target.blur();
  }
});

$('#arqueo-franjas').addEventListener('click', async (e) => {
  if (e.target.id === 'btn-franjas-sugeridas') {
    for (const nombre of SUGERIDAS) {
      const r = await api('/api/franjas', { method: 'POST', body: JSON.stringify({ nombre, monto: 0 }) });
      franjasCache.push({ id: r.id, nombre, monto: 0 });
    }
    renderArqueo();
    return;
  }
  const equis = e.target.closest('.franja-x');
  if (equis) {
    const f = franjasCache.find((x) => x.id === +equis.closest('.franja').dataset.id);
    if (f && await confirmar(`¿Quitar la franja "${f.nombre}"?`, { peligro: true, ok: 'Quitar' })) {
      await api('/api/franjas/' + f.id, { method: 'DELETE' });
      franjasCache = franjasCache.filter((x) => x.id !== f.id);
      renderArqueo();
    }
  }
});

const dlgFranja = $('#dlg-franja');
$('#btn-franja-nueva').addEventListener('click', () => {
  $('#form-franja').reset();
  dlgFranja.showModal();
});
$('#form-franja').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgFranja.close(); return; }
  if (!e.target.reportValidity()) return;
  const nombre = e.target.nombre.value.trim();
  const monto = numeroDinero(e.target.monto.value);
  const r = await api('/api/franjas', { method: 'POST', body: JSON.stringify({ nombre, monto }) });
  franjasCache.push({ id: r.id, nombre, monto });
  dlgFranja.close();
  renderArqueo();
});

function asegurarAnio(sel, a) {
  if (![...sel.options].some((o) => +o.value === a)) {
    const idx = [...sel.options].findIndex((o) => +o.value < a); // lista en orden descendente
    sel.add(new Option(String(a), String(a)), idx === -1 ? null : idx);
  }
}
function moverMes(delta) {
  let a = +$('#men-anio').value;
  let m = +$('#men-mes').value + delta;
  if (m < 1) { m = 12; a--; }
  if (m > 12) { m = 1; a++; }
  asegurarAnio($('#men-anio'), a);
  $('#men-anio').value = String(a);
  $('#men-mes').value = String(m);
  cargarMensajeria();
}
$('#men-prev').addEventListener('click', () => moverMes(-1));
$('#men-sig').addEventListener('click', () => moverMes(1));

const dlgItem = $('#dlg-item');
let itemEditando = null;   // id cuando se edita, null cuando es nuevo
let itemContexto = null;   // { fecha, tipo }
let volverADetalle = false; // true si el formulario se abrió desde el detalle

// Al cerrar el formulario (guardar, cancelar o Esc), si se venía del detalle
// de una franja, se regresa a ese detalle con los datos ya refrescados
dlgItem.addEventListener('close', () => {
  if (!volverADetalle) return;
  volverADetalle = false;
  if (itemContexto) abrirDetalle(itemContexto.fecha, itemContexto.tipo);
});

function abrirDialogoItem({ id, fecha, tipo, monto, concepto }) {
  itemEditando = id || null;
  itemContexto = { fecha, tipo };
  const cat = CATS.find((c) => c.tipo === tipo);
  const bonita = new Date(fecha + 'T00:00:00')
    .toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' });
  $('#dlg-item-titulo').textContent = `${id ? 'Editar' : 'Agregar'} ${cat.icono} ${cat.nombre} — ${bonita}`;
  const f = $('#form-item');
  f.reset();
  if (monto != null) ponerDinero(f.monto, monto);
  f.concepto.value = concepto || '';
  dlgItem.showModal();
}

$('#calendario').addEventListener('click', (e) => {
  const mas = e.target.closest('.btn-mas');
  if (mas) {
    volverADetalle = false;
    abrirDialogoItem({ fecha: mas.dataset.fecha, tipo: mas.dataset.tipo });
    return;
  }
  const total = e.target.closest('.cat-total');
  if (total) abrirDetalle(total.dataset.fecha, total.dataset.tipo);
});

// ---- detalle del día: listado de registros de una categoría
const dlgDetalle = $('#dlg-detalle');
let detalleContexto = null; // { fecha, tipo }

function abrirDetalle(fecha, tipo) {
  detalleContexto = { fecha, tipo };
  renderDetalle();
  if (!dlgDetalle.open) dlgDetalle.showModal();
}

function renderDetalle() {
  const { fecha, tipo } = detalleContexto;
  const its = itemsMes.filter((x) => x.fecha === fecha && x.tipo === tipo);
  if (!its.length) { if (dlgDetalle.open) dlgDetalle.close(); return; }
  const cat = CATS.find((c) => c.tipo === tipo);
  const bonita = new Date(fecha + 'T00:00:00')
    .toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' });
  $('#dlg-detalle-titulo').textContent = `${cat.icono} ${cat.nombre} — ${bonita}`;
  $('#dlg-detalle-lista').innerHTML = its.map((x) => `
    <div class="detalle-fila" data-id="${x.id}" title="Clic para editar">
      <span class="detalle-monto">${fmt(x.monto)}</span>
      <span class="detalle-concepto">${esc(x.concepto || '—')}</span>
      <button class="pill-x" data-id="${x.id}" title="Retirar este registro">×</button>
    </div>`).join('');
  const suma = its.reduce((s, x) => s + x.monto, 0);
  $('#dlg-detalle-total').textContent =
    `Total: ${fmt(suma)} · ${its.length} registro${its.length === 1 ? '' : 's'}`;
}

$('#dlg-detalle-lista').addEventListener('click', async (e) => {
  const equis = e.target.closest('.pill-x');
  if (equis) {
    const it = itemsMes.find((x) => x.id === +equis.dataset.id);
    if (it && await confirmar(`¿Retirar ${fmt(it.monto)}${it.concepto ? ` (${it.concepto})` : ''}?`, { peligro: true, ok: 'Retirar' })) {
      await api('/api/mensajeria/items/' + it.id, { method: 'DELETE' });
      await cargarMensajeria();
      renderDetalle();
    }
    return;
  }
  const fila = e.target.closest('.detalle-fila');
  if (fila) {
    const it = itemsMes.find((x) => x.id === +fila.dataset.id);
    if (it) {
      dlgDetalle.close();
      volverADetalle = true;
      abrirDialogoItem(it);
    }
  }
});

$('#btn-detalle-agregar').addEventListener('click', () => {
  dlgDetalle.close();
  volverADetalle = true;
  abrirDialogoItem(detalleContexto);
});
$('#btn-detalle-cerrar').addEventListener('click', () => dlgDetalle.close());

$('#form-item').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgItem.close(); return; }
  if (!e.target.reportValidity()) return;
  const datos = {
    fecha: itemContexto.fecha, tipo: itemContexto.tipo,
    monto: numeroDinero(e.target.monto.value), concepto: e.target.concepto.value || null,
  };
  if (itemEditando) await api('/api/mensajeria/items/' + itemEditando, { method: 'PUT', body: JSON.stringify(datos) });
  else await api('/api/mensajeria/items', { method: 'POST', body: JSON.stringify(datos) });
  // refrescar antes de cerrar: si hay que volver al detalle, que salga al día
  await cargarMensajeria();
  dlgItem.close();
});

// Cada módulo se apunta solo en el registro de core.js: así el despachador de
// pestañas no tiene que conocerlos de antemano.
CARGADORES.mensajeria = cargarMensajeria;
