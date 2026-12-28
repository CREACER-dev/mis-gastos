'use strict';
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).


// ------------------------------------------------------------- registro de módulos
// Cada archivo js/<modulo>.js se apunta solo aquí al final, en vez de estar
// escrito a mano en el despachador de pestañas. Así agregar una funcionalidad
// nueva no obliga a acordarse de tocar sesion.js (si se olvidaba, tocar la
// pestaña reventaba con "is not a function").
//
//   CARGADORES.mensajeria = cargarMensajeria;   // al final de mensajeria.js
//   AL_INICIAR.push(() => { ... });             // lo que haya que hacer al entrar
//
// Viven en core.js porque es el PRIMER script que se carga: los demás ya lo
// encuentran definido.
const CARGADORES = {};
const AL_INICIAR = [];

// La fecha de HOY en hora de Colombia, tal como la ve el SERVIDOR. El reloj del
// teléfono puede estar mal configurado, y hay funcionalidades donde la fecha
// forma parte de la llave del dato: ahí no se puede usar new Date().
// La rellena iniciar() con lo que responde /api/sesion.
let HOY_BOGOTA = null;

// ------------------------------------------------------------- utilidades
const $ = (sel) => document.querySelector(sel);
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio',
  'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const COP = new Intl.NumberFormat('es-CO', {
  style: 'currency', currency: 'COP', maximumFractionDigits: 0,
});
const fmt = (v) => COP.format(v || 0);
const fmtEje = (v) => {
  if (Math.abs(v) >= 1e6) return (v / 1e6).toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' M';
  if (Math.abs(v) >= 1e3) return Math.round(v / 1e3) + ' k';
  return String(v);
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ------------------------------------------------------------- avisos y confirmación
// `accion` ({ texto, alPulsar }) le pone al aviso un botón, como "Deshacer", y
// `duracion` (ms) lo deja en pantalla más de lo normal para dar tiempo a usarlo.
function toast(mensaje, tipo = 'ok', { accion = null, duracion = 0 } = {}) {
  const t = document.createElement('div');
  t.className = `toast toast-${tipo}`;
  t.textContent = mensaje;
  const quitar = () => {
    t.classList.remove('visible');
    setTimeout(() => t.remove(), 250);
  };
  if (accion) {
    t.classList.add('toast-con-accion');
    const boton = document.createElement('button');
    boton.type = 'button';
    boton.textContent = accion.texto;
    boton.addEventListener('click', () => { quitar(); accion.alPulsar(); });
    t.appendChild(boton);
  }
  $('#toasts').appendChild(t);
  requestAnimationFrame(() => t.classList.add('visible'));
  setTimeout(quitar, duracion || (tipo === 'error' ? 4500 : 2800));
}

let resolverConfirm = null;
let tempConfirm = null;
// `retardo` (ms): el botón de aceptar arranca apagado ese instante. Es para las
// acciones que se disparan con un solo clic: el diálogo sale centrado y puede
// quedar justo debajo del puntero, así que sin esto un doble clic sin querer
// sobre lo que lo abrió puede caer en el botón y confirmar solo.
function confirmar(mensaje, { peligro = false, ok = 'Confirmar', retardo = 0 } = {}) {
  $('#confirmar-msg').textContent = mensaje;
  const btn = $('#confirmar-si');
  btn.textContent = ok;
  btn.classList.toggle('btn-peligro-solido', peligro);
  clearTimeout(tempConfirm);
  btn.disabled = retardo > 0;
  if (retardo > 0) tempConfirm = setTimeout(() => { btn.disabled = false; }, retardo);
  $('#dlg-confirmar').showModal();
  return new Promise((res) => { resolverConfirm = res; });
}
function cerrarConfirm(valor) {
  const r = resolverConfirm;
  resolverConfirm = null;
  if ($('#dlg-confirmar').open) $('#dlg-confirmar').close();
  if (r) r(valor);
}
$('#confirmar-si').addEventListener('click', () => cerrarConfirm(true));
$('#confirmar-no').addEventListener('click', () => cerrarConfirm(false));
$('#dlg-confirmar').addEventListener('close', () => cerrarConfirm(false)); // Esc u otro cierre

async function api(ruta, opciones = {}) {
  let r;
  try {
    r = await fetch(ruta, {
      headers: { 'Content-Type': 'application/json' },
      ...opciones,
    });
  } catch {
    // Sin conexión o servidor inalcanzable: avisar en vez de fallar en silencio
    toast('Sin conexión. Revisa tu internet e inténtalo de nuevo.', 'error');
    throw new Error('sin-conexion');
  }
  if (r.status === 401) {
    $('#login').classList.add('visible');
    throw new Error('sesion');
  }
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    toast(e.error || 'Error en el servidor', 'error');
    throw new Error(e.error || r.statusText);
  }
  return r.json();
}

// ------------------------------------------------------------- tooltip
const tooltip = $('#tooltip');
function mostrarTooltip(html, x, y) {
  tooltip.innerHTML = html;
  tooltip.style.display = 'block';
  const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
  tooltip.style.left = Math.min(x + 14, window.innerWidth - w - 8) + 'px';
  tooltip.style.top = Math.max(8, Math.min(y - h - 10, window.innerHeight - h - 8)) + 'px';
}
function ocultarTooltip() { tooltip.style.display = 'none'; }
const filaTip = (nombre, valor) => `<div class="t-fila"><span>${nombre}</span><b>${fmt(valor)}</b></div>`;
