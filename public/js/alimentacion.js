'use strict';
/* global CARGADORES, AL_INICIAR, HOY_BOGOTA, MODULOS_ACTIVOS, COMIDAS_CO,
   $, api, esc, toast, confirmar, formatoMiles */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ============================================================= PLAN ALIMENTICIO
// La idea de todo el módulo: anotar el almuerzo tiene que costar UN toque.
// Cada plato que se registra una vez queda como botón para la próxima.

// Emoji sin selector de variación: los que llevan "️" no se dibujan bien
// en algunos navegadores y salen como un cuadrito.
const FRANJAS_INFO = {
  desayuno: { icono: '🌅', nombre: 'Desayuno' },
  almuerzo: { icono: '🍛', nombre: 'Almuerzo' },
  cena: { icono: '🌙', nombre: 'Cena' },
  algo: { icono: '🍪', nombre: 'Algo' },
};
const SEMAFORO = { liviano: '🟢', normal: '🟡', pesado: '🔴' };

let comidaHoy = null;      // respuesta completa de /api/alimentacion/hoy
let franjaAbierta = null;  // cuál está desplegada en la vista HOY

// Las calorías estimadas se redondean a 50: dar "1.847 kcal" sería fingir una
// precisión que no tenemos.
const redondear50 = (v) => Math.round(v / 50) * 50;
const kcalTexto = (v, estimado) => (estimado ? '~' : '') + formatoMiles(redondear50(v));

// Una huella por registro para que un reintento sin señal no duplique.
const nuevaClave = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

async function cargarAlimentacion(fecha) {
  const q = fecha ? `?fecha=${fecha}` : '';
  comidaHoy = await api('/api/alimentacion/hoy' + q);
  if (!franjaAbierta || !comidaHoy.franjas.includes(franjaAbierta)) {
    franjaAbierta = comidaHoy.franjas.includes(comidaHoy.franjaAhora)
      ? comidaHoy.franjaAhora : comidaHoy.franjas[0];
  }
  renderComidaHoy();
  renderTiraResumen();
}

// ---------------------------------------------------------------- vista HOY
function renderComidaHoy() {
  const d = comidaHoy;
  const cont = $('#comida-hoy');
  const total = d.registros.reduce((s, r) => s + (r.kcal || 0), 0);
  const hayEstimado = d.registros.some((r) => r.estimado);

  // Aviso de madrugada: si el "día de comida" no es el del reloj, hay que
  // decirlo o el usuario cree que se le borró lo de anoche.
  const aviso = d.fecha !== d.hoyReal
    ? `<p class="comida-aviso">Estás anotando el día ${fechaLarga(d.fecha)}, no el de hoy.</p>` : '';

  let cabecera;
  if (d.meta) {
    const pct = Math.min(100, Math.round((total / d.meta) * 100));
    cabecera = `
      <div class="comida-barra-caja">
        <div class="comida-barra"><span style="width:${pct}%"></span></div>
        <div class="comida-cifra">${kcalTexto(total, hayEstimado)} <small>de ${formatoMiles(d.meta)}</small></div>
      </div>`;
  } else {
    // Sin meta la app funciona igual: en vez de números, el semáforo del día.
    const puntos = d.franjas.map((f) => {
      const rs = d.registros.filter((r) => r.franja === f);
      return `<span class="comida-punto" title="${FRANJAS_INFO[f].nombre}">${
        rs.length ? (SEMAFORO[rs[0].peso] || '🟡') : '⚪'}</span>`;
    }).join('');
    cabecera = `<div class="comida-puntos">${puntos}
      <span class="comida-cifra-suave">${total ? kcalTexto(total, hayEstimado) + ' aprox.' : 'Sin anotar todavía'}</span></div>`;
  }

  cont.innerHTML = `
    <div class="comida-cab">
      <div class="comida-fecha">${fechaLarga(d.fecha)}</div>
      ${aviso}
      ${cabecera}
      <button class="secundario" id="comida-ayer">Lo mismo de ayer</button>
    </div>
    ${d.franjas.map((f) => bloqueFranja(f)).join('')}`;
}

function bloqueFranja(f) {
  const d = comidaHoy;
  const info = FRANJAS_INFO[f];
  const rs = d.registros.filter((r) => r.franja === f);
  const abierta = f === franjaAbierta;
  const subtotal = rs.reduce((s, r) => s + (r.kcal || 0), 0);

  if (!abierta) {
    const resumen = rs.length
      ? rs.map((r) => esc(r.nombre)).join(', ') + ` · ${kcalTexto(subtotal, rs.some((r) => r.estimado))}`
      : 'sin anotar';
    return `<button class="comida-franja cerrada" data-franja="${f}">
      <span class="cf-icono">${info.icono}</span>
      <span class="cf-nombre">${info.nombre}</span>
      <span class="cf-resumen">${esc(resumen)}</span>
    </button>`;
  }

  const chips = rs.map((r) => `
    <span class="comida-chip" data-id="${r.id}">
      <button class="chip-porcion" data-accion="porcion" title="Tocar para cambiar la cantidad">
        ${esc(r.nombre)}${r.porcion !== 1 ? ` ×${String(r.porcion).replace('.', ',')}` : ''}
        <small>${kcalTexto(r.kcal, r.estimado)}</small></button>
      <button class="chip-x" data-accion="quitar" title="Quitar">×</button>
    </span>`).join('');

  const favs = (d.favoritos[f] || []).map((p) => `
    <button class="plato-btn" data-plato="${p.id}">
      <span class="pb-nombre">${esc(p.nombre)}</span>
      <span class="pb-kcal">${p.kcal == null ? '~' + formatoMiles(redondear50(d.estimacion[f][p.peso])) : formatoMiles(p.kcal)}</span>
    </button>`).join('');

  return `<section class="comida-franja abierta" data-franja="${f}">
    <header class="cf-cab">
      <span class="cf-icono">${info.icono}</span>
      <span class="cf-nombre">${info.nombre}</span>
      ${rs.length ? `<span class="cf-subtotal">${kcalTexto(subtotal, rs.some((r) => r.estimado))}</span>` : ''}
    </header>
    ${chips ? `<div class="comida-chips">${chips}</div>` : ''}
    <div class="platos-rejilla">${favs}
      <button class="plato-btn plato-otro" data-accion="nuevo">+ otro</button></div>
  </section>`;
}

// "domingo, 16 de agosto" -> "Domingo, 16 de agosto". Solo la primera letra:
// en español los días y los meses van en minúscula.
function fechaLarga(iso) {
  const [a, m, d] = iso.split('-').map(Number);
  const texto = new Date(a, m - 1, d).toLocaleDateString('es-CO',
    { weekday: 'long', day: 'numeric', month: 'long' });
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

// ------------------------------------------------- la tira de un toque en Resumen
function renderTiraResumen() {
  const tira = $('#tira-comida');
  const d = comidaHoy;
  if (!d || !d.sugerido) { tira.classList.add('oculto'); return; }
  const f = d.franjaAhora;
  const p = d.sugerido;
  tira.classList.remove('oculto');
  tira.innerHTML = `
    <span class="tira-texto">${FRANJAS_INFO[f].icono} ${FRANJAS_INFO[f].nombre} de hoy:
      <b>${esc(p.nombre)}</b></span>
    <button class="tira-si" data-plato="${p.id}" data-franja="${f}" title="Anotar ${esc(p.nombre)}">✓</button>
    <button class="tira-otro" title="Elegir otra cosa">otro</button>`;
}

// ---------------------------------------------------------------- acciones
async function anotar({ plato_id, nombre, peso, kcal, franja, porcion }) {
  const r = await api('/api/alimentacion/registros', {
    method: 'POST',
    body: JSON.stringify({
      fecha: comidaHoy ? comidaHoy.fecha : undefined,
      franja: franja || franjaAbierta, plato_id, nombre, peso, kcal,
      porcion: porcion || 1, clave: nuevaClave(),
    }),
  });
  await cargarAlimentacion(comidaHoy ? comidaHoy.fecha : undefined);
  toast(`Anotado: ${r.nombre}`, 'ok');
  return r;
}

$('#comida-hoy').addEventListener('click', async (e) => {
  const btnFranja = e.target.closest('.comida-franja.cerrada');
  if (btnFranja) { franjaAbierta = btnFranja.dataset.franja; renderComidaHoy(); return; }

  if (e.target.closest('#comida-ayer')) {
    const r = await api('/api/alimentacion/copiar-dia', {
      method: 'POST', body: JSON.stringify({ a: comidaHoy.fecha }),
    });
    await cargarAlimentacion(comidaHoy.fecha);
    toast(`Copiados ${r.copiados} registros de ayer`, 'ok');
    return;
  }

  const plato = e.target.closest('.plato-btn[data-plato]');
  if (plato) {
    const f = plato.closest('.comida-franja').dataset.franja;
    await anotar({ plato_id: +plato.dataset.plato, franja: f });
    return;
  }

  if (e.target.closest('[data-accion="nuevo"]')) {
    abrirDlgPlato(e.target.closest('.comida-franja').dataset.franja);
    return;
  }

  const chip = e.target.closest('.comida-chip');
  if (!chip) return;
  const id = +chip.dataset.id;
  const reg = comidaHoy.registros.find((r) => r.id === id);
  if (!reg) return;

  if (e.target.closest('[data-accion="quitar"]')) {
    await api('/api/alimentacion/registros/' + id, { method: 'DELETE' });
    await cargarAlimentacion(comidaHoy.fecha);
    return;
  }
  if (e.target.closest('[data-accion="porcion"]')) {
    // Cicla la cantidad sin abrir nada: ×1 → ×1,5 → ×2 → ×0,5 → ×1
    const ciclo = [1, 1.5, 2, 0.5];
    const siguiente = ciclo[(ciclo.indexOf(reg.porcion) + 1) % ciclo.length];
    await api('/api/alimentacion/registros/' + id, {
      method: 'PUT', body: JSON.stringify({ porcion: siguiente }),
    });
    await cargarAlimentacion(comidaHoy.fecha);
  }
});

$('#tira-comida').addEventListener('click', async (e) => {
  const si = e.target.closest('.tira-si');
  if (si) {
    await anotar({ plato_id: +si.dataset.plato, franja: si.dataset.franja });
    return;
  }
  if (e.target.closest('.tira-otro')) {
    document.querySelector('#pestanas button[data-vista="alimentacion"]').click();
  }
});

// ---------------------------------------------------------------- plato nuevo
const dlgPlato = $('#dlg-plato');

function abrirDlgPlato(franja) {
  const form = $('#form-plato');
  form.reset();
  form.franja.value = franja || franjaAbierta || 'almuerzo';
  form.peso.value = 'normal';
  $('#plato-error').textContent = '';
  dlgPlato.showModal();
}

// Sugerencias del catálogo mientras escribe: si acierta un nombre conocido, le
// pre-rellena semáforo y calorías para que no tenga que inventarse nada.
$('#plato-nombre').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  if (q.length < 2) { $('#plato-sugerencias').innerHTML = ''; return; }
  const hit = COMIDAS_CO.filter((c) => c.nombre.toLowerCase().includes(q)).slice(0, 4);
  $('#plato-sugerencias').innerHTML = hit.map((c) =>
    `<button type="button" class="sug" data-nombre="${esc(c.nombre)}" data-peso="${c.peso}"
       data-kcal="${c.kcal}" data-franja="${c.franja}">${esc(c.nombre)}</button>`).join('');
});

$('#plato-sugerencias').addEventListener('click', (e) => {
  const b = e.target.closest('.sug');
  if (!b) return;
  const form = $('#form-plato');
  form.nombre.value = b.dataset.nombre;
  form.peso.value = b.dataset.peso;
  form.kcal.value = b.dataset.kcal;
  form.franja.value = b.dataset.franja;
  $('#plato-sugerencias').innerHTML = '';
});

$('#form-plato').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgPlato.close(); return; }
  const form = e.target;
  if (!form.nombre.value.trim()) {
    $('#plato-error').textContent = 'Ponle un nombre';
    return;
  }
  await anotar({
    nombre: form.nombre.value.trim(),
    peso: form.peso.value,
    kcal: form.kcal.value === '' ? '' : +form.kcal.value,
    franja: form.franja.value,
  });
  dlgPlato.close();
});

// ---------------------------------------------------------------- mis platos
async function cargarMisPlatos() {
  const platos = await api('/api/alimentacion/platos');
  const activos = platos.filter((p) => !p.archivado);
  $('#platos-lista').innerHTML = activos.length ? activos.map((p) => `
    <div class="plato-fila" data-id="${p.id}">
      <span class="pf-semaforo" title="${p.peso}">${SEMAFORO[p.peso] || '🟡'}</span>
      <span class="pf-nombre">${esc(p.nombre)}
        <small>${p.franja ? FRANJAS_INFO[p.franja].nombre : 'cualquier momento'}${
  p.usos ? ` · ${p.usos} ${p.usos === 1 ? 'vez' : 'veces'} este mes` : ''}</small></span>
      <span class="pf-kcal">${p.kcal == null
    ? '<em title="Se estima por el semáforo. Tócalo para corregir">estimado</em>'
    : formatoMiles(p.kcal) + ' kcal'}</span>
      <button class="btn-reset" data-accion="fijar" title="${p.fijado ? 'Quitar de los fijos' : 'Mostrar siempre de primero'}">${p.fijado ? '📌' : '📍'}</button>
      <button class="btn-reset" data-accion="archivar" title="Quitarlo de la lista (el historial no cambia)">×</button>
    </div>`).join('')
    : '<p class="vacio">Todavía no tienes platos. Anota una comida y aparecerán aquí.</p>';
}

$('#platos-lista').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-accion]');
  if (!btn) return;
  const fila = btn.closest('.plato-fila');
  const id = +fila.dataset.id;
  if (btn.dataset.accion === 'archivar') {
    if (!(await confirmar(`¿Quitar "${fila.querySelector('.pf-nombre').textContent.trim()}" de tu lista? Lo que ya anotaste no cambia.`,
      { ok: 'Quitar', peligro: true }))) return;
    await api('/api/alimentacion/platos/' + id, { method: 'DELETE' });
  } else if (btn.dataset.accion === 'fijar') {
    await api('/api/alimentacion/platos/' + id, {
      method: 'PUT', body: JSON.stringify({ fijado: btn.textContent.trim() === '📍' }),
    });
  }
  await cargarMisPlatos();
  if (comidaHoy) await cargarAlimentacion(comidaHoy.fecha);
});

// ---------------------------------------------------------------- sub-vistas
$('#comida-subvistas').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-sub]');
  if (!b) return;
  document.querySelectorAll('#comida-subvistas button').forEach((x) => x.classList.toggle('activa', x === b));
  document.querySelectorAll('.comida-sub').forEach((s) => s.classList.toggle('oculto', s.dataset.sub !== b.dataset.sub));
  if (b.dataset.sub === 'platos') cargarMisPlatos();
});

// Cada módulo se apunta solo en el registro de core.js: así el despachador de
// pestañas no tiene que conocerlos de antemano.
CARGADORES.alimentacion = () => cargarAlimentacion();

// La tira de Resumen necesita los datos aunque el usuario no entre a la pestaña
AL_INICIAR.push(async () => {
  if (MODULOS_ACTIVOS.has('alimentacion')) await cargarAlimentacion();
  else $('#tira-comida').classList.add('oculto');
});
