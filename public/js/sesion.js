'use strict';
/* global CARGADORES, AL_INICIAR, HOY_BOGOTA:writable, $, MESES, api, confirmar, esc, toast, franjasCargadas:writable,
   cargarResumen, cargarMovimientos, cargarDeudas, cargarMensajeria, cargarAjustes, MODULO_BOLSILLOS, alternarBolsillos */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ------------------------------------------------------------- sesión
// Alternar entre los formularios de login y registro
$('#ir-registro').addEventListener('click', (e) => {
  e.preventDefault();
  $('#form-login').classList.add('oculto');
  $('#form-registro').classList.remove('oculto');
});
$('#ir-login').addEventListener('click', (e) => {
  e.preventDefault();
  $('#form-registro').classList.add('oculto');
  $('#form-login').classList.remove('oculto');
});

$('#form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usuario: $('#login-usuario').value, password: $('#login-pass').value }),
  });
  const d = await r.json().catch(() => ({}));
  if (r.ok) {
    $('#login').classList.remove('visible');
    $('#login-pass').value = '';
    $('#login-error').textContent = '';
    iniciar();
  } else {
    $('#login-error').textContent = d.error || 'No se pudo iniciar sesión';
  }
});

$('#form-registro').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await fetch('/api/registro', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      usuario: $('#reg-usuario').value, nombre: $('#reg-nombre').value,
      password: $('#reg-pass').value, clave: $('#reg-clave').value,
    }),
  });
  const d = await r.json().catch(() => ({}));
  if (r.ok) {
    $('#login').classList.remove('visible');
    $('#reg-pass').value = '';
    $('#reg-error').textContent = '';
    iniciar();
  } else {
    $('#reg-error').textContent = d.error || 'No se pudo crear la cuenta';
  }
});

$('#btn-salir').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  location.reload();
});

// Cambiar contraseña
$('#btn-usuario').addEventListener('click', () => {
  $('#form-password').reset();
  $('#password-error').textContent = '';
  $('#dlg-password').showModal();
});
$('#form-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { $('#dlg-password').close(); return; }
  if (!e.target.reportValidity()) return;
  const r = await fetch('/api/cambiar-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actual: e.target.actual.value, nueva: e.target.nueva.value }),
  });
  const d = await r.json().catch(() => ({}));
  if (r.ok) { $('#dlg-password').close(); toast('Contraseña actualizada'); }
  else { $('#password-error').textContent = d.error || 'No se pudo cambiar'; }
});

// ---- panel de administración (restablecer contraseñas) ----
const dlgAdmin = $('#dlg-admin');

$('#ir-admin').addEventListener('click', (e) => {
  e.preventDefault();
  $('#dlg-password').close();
  abrirAdmin();
});

$('#admin-cerrar').addEventListener('click', () => dlgAdmin.close());

// "Desde el 19 jul 2026" — la fecha de alta guardada en la columna `creado`.
function desdeCuando(iso) {
  if (!iso) return '';
  const f = new Date(iso);
  if (isNaN(f)) return '';
  return 'desde el ' + f.toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' });
}

async function abrirAdmin() {
  $('#admin-temporal').classList.add('oculto');
  $('#admin-temporal').innerHTML = '';
  const d = await api('/api/admin/usuarios');
  const otros = d.usuarios.filter((u) => u.id !== d.yo);
  $('#admin-lista').innerHTML = otros.length
    ? otros.map((u) => `
        <div class="admin-fila" data-id="${u.id}" data-nombre="${esc(u.nombre || u.usuario)}">
          <span class="admin-nombre">${esc(u.nombre || u.usuario)} <small>@${esc(u.usuario)}</small>
            <small class="admin-desde">${desdeCuando(u.creado)}</small></span>
          ${u.id === d.principal ? '<span class="chip">principal</span>' : ''}
          ${u.es_admin ? '<span class="chip">admin</span>' : ''}
          ${u.bloqueado ? '<span class="chip pdt">bloqueada</span>' : ''}
          <button class="btn-reset" data-accion="reset" title="Genera una contraseña temporal">Restablecer</button>
          ${u.bloqueado ? '' : `
          <button class="btn-reset" data-accion="admin" data-admin="${u.es_admin ? 1 : 0}"
            title="${u.es_admin
              ? 'Dejar de ser administrador: ya no podrá gestionar cuentas'
              : 'Hacerlo administrador: podrá restablecer contraseñas, incluida la tuya'}">
            ${u.es_admin ? 'Quitar admin' : 'Hacer admin'}</button>`}
          ${u.es_admin ? '' : `
          <button class="btn-reset" data-accion="bloquear" data-bloqueado="${u.bloqueado ? 1 : 0}"
            title="${u.bloqueado ? 'Devolverle el acceso' : 'Quitarle el acceso (sus datos se conservan)'}">
            ${u.bloqueado ? 'Desbloquear' : 'Bloquear'}</button>
          <button class="btn-reset btn-peligro" data-accion="eliminar"
            title="Eliminar la cuenta y TODOS sus datos">🗑️</button>`}
        </div>`).join('')
    : '<p class="vacio">Aún no hay otras cuentas. Cuando tus hermanos se registren, aparecerán aquí.</p>';
  if (!dlgAdmin.open) dlgAdmin.showModal();
}

$('#admin-lista').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-accion]');
  if (!btn) return;
  const fila = btn.closest('.admin-fila');
  const id = fila.dataset.id;
  const nombre = fila.dataset.nombre;

  if (btn.dataset.accion === 'reset') {
    if (!(await confirmar(`¿Restablecer la contraseña de ${nombre}? Se generará una temporal que deberás pasarle.`,
      { ok: 'Restablecer' }))) return;
    const d = await api('/api/admin/usuarios/' + id + '/reset', { method: 'POST' });
    const cont = $('#admin-temporal');
    cont.classList.remove('oculto');
    cont.innerHTML = `
      <div><b>Contraseña temporal de ${esc(d.nombre || d.usuario)}:</b></div>
      <div class="temp-clave">
        <code id="temp-valor">${esc(d.temporal)}</code>
        <button type="button" class="btn-copiar" id="temp-copiar">Copiar</button>
      </div>
      <p class="temp-ayuda">Pásasela a ${esc(d.nombre || d.usuario)}. Cuando entre, que la cambie
        por una suya desde el botón con su nombre.</p>`;
    cont.scrollIntoView({ block: 'nearest' });
    return;
  }

  if (btn.dataset.accion === 'admin') {
    const yaEsAdmin = btn.dataset.admin === '1';
    const mensaje = yaEsAdmin
      ? `¿Quitarle el rol de administrador a ${nombre}? Dejará de poder gestionar cuentas.`
      : `¿Hacer administrador a ${nombre}? Podrá gestionar cuentas y restablecer contraseñas, incluida la tuya. Tener dos administradores es lo que permite recuperar el acceso si olvidas la clave.`;
    if (!(await confirmar(mensaje, { ok: yaEsAdmin ? 'Quitar admin' : 'Hacer admin', peligro: yaEsAdmin }))) return;
    await api('/api/admin/usuarios/' + id + '/admin', {
      method: 'POST', body: JSON.stringify({ admin: !yaEsAdmin }),
    });
    toast(yaEsAdmin ? `${nombre} ya no es administrador` : `${nombre} ahora es administrador`, 'ok');
    abrirAdmin();
    return;
  }

  if (btn.dataset.accion === 'bloquear') {
    const estaBloqueado = btn.dataset.bloqueado === '1';
    const mensaje = estaBloqueado
      ? `¿Devolverle el acceso a ${nombre}?`
      : `¿Bloquear a ${nombre}? No podrá entrar (sus datos se conservan) hasta que lo desbloquees.`;
    if (!(await confirmar(mensaje, { ok: estaBloqueado ? 'Desbloquear' : 'Bloquear', peligro: !estaBloqueado }))) return;
    await api('/api/admin/usuarios/' + id + '/bloquear', {
      method: 'POST', body: JSON.stringify({ bloquear: !estaBloqueado }),
    });
    abrirAdmin();
    return;
  }

  if (btn.dataset.accion === 'eliminar') {
    if (!(await confirmar(`¿Eliminar la cuenta de ${nombre}? Se borrarán TODOS sus datos (movimientos, mensajería, deudas…).`,
      { peligro: true, ok: 'Continuar' }))) return;
    if (!(await confirmar(`Última confirmación: esta acción NO se puede deshacer. ¿Eliminar definitivamente a ${nombre}?`,
      { peligro: true, ok: 'Eliminar definitivamente' }))) return;
    await api('/api/admin/usuarios/' + id, { method: 'DELETE' });
    abrirAdmin();
  }
});

$('#admin-temporal').addEventListener('click', async (e) => {
  if (!e.target.closest('#temp-copiar')) return;
  const clave = $('#temp-valor').textContent;
  try {
    await navigator.clipboard.writeText(clave);
    e.target.textContent = '¡Copiada!';
    setTimeout(() => { if ($('#temp-copiar')) $('#temp-copiar').textContent = 'Copiar'; }, 1500);
  } catch { /* si el navegador no deja copiar, la clave igual está visible */ }
});

// ------------------------------------------------------------- pestañas
$('#pestanas').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn || !btn.dataset.vista) return;
  document.querySelectorAll('#pestanas button').forEach((b) => b.classList.toggle('activa', b === btn));
  document.querySelectorAll('.vista').forEach((v) => v.classList.remove('activa'));
  $('#vista-' + btn.dataset.vista).classList.add('activa');
  const cargar = CARGADORES[btn.dataset.vista];
  if (cargar) cargar();
});

// ------------------------------------------------------------- arranque
let ANIOS = [];
let MODULOS_ACTIVOS = new Set();
const HOY = new Date();

// Muestra u oculta TODO lo que dependa de una funcionalidad. Cada elemento se
// marca en el HTML con data-modulo="<id>"; así agregar una funcionalidad nueva
// no obliga a volver a tocar esta función.
function aplicarModulos() {
  document.querySelectorAll('[data-modulo]').forEach((el) => {
    el.classList.toggle('oculto', !MODULOS_ACTIVOS.has(el.dataset.modulo));
  });
  // Si el usuario estaba parado en la pestaña de una funcionalidad que acaba de
  // apagar, se la deja en Resumen en vez de dejarlo mirando una vista vacía.
  const activa = document.querySelector('#pestanas button.activa');
  if (activa && activa.classList.contains('oculto')) {
    document.querySelector('#pestanas button[data-vista="resumen"]').click();
  }
}

// ---- catálogo de funcionalidades (botón ➕) ----
const dlgModulos = $('#dlg-modulos');

async function abrirModulos() {
  const catalogo = await api('/api/modulos');
  $('#modulos-lista').innerHTML = catalogo.map((m) => `
    <div class="modulo-fila" data-id="${m.id}">
      <div class="modulo-info">
        <b>${esc(m.nombre)}</b>
        <p>${esc(m.descripcion)}</p>
      </div>
      <button class="${m.activo ? 'secundario' : 'primario'}" data-activo="${m.activo ? 1 : 0}">
        ${m.activo ? 'Desactivar' : 'Activar'}</button>
    </div>`).join('');
  if (!dlgModulos.open) dlgModulos.showModal();
}

$('#btn-modulos').addEventListener('click', abrirModulos);
$('#modulos-cerrar').addEventListener('click', () => dlgModulos.close());

$('#modulos-lista').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-activo]');
  if (!btn) return;
  const fila = btn.closest('.modulo-fila');
  const id = fila.dataset.id;
  const activo = btn.dataset.activo === '1';
  // «Plata por bolsillos» no se enciende ni se apaga como las demás: al activarla
  // pide su punto de partida y al desactivarla sí borra algo (js/bolsillos.js)
  if (id === MODULO_BOLSILLOS) { await alternarBolsillos(activo); return; }
  if (activo && !(await confirmar('¿Desactivar esta funcionalidad? No se borra nada: tus datos quedan guardados por si la reactivas.',
    { ok: 'Desactivar' }))) return;
  await api('/api/modulos/' + id, { method: 'POST', body: JSON.stringify({ activar: !activo }) });
  if (activo) MODULOS_ACTIVOS.delete(id); else MODULOS_ACTIVOS.add(id);
  aplicarModulos();
  abrirModulos();
  cargarResumen();      // la card y el panel de mensajería dependen del módulo
  cargarMovimientos();  // la fila AUTO también
});

// Pide la lista de años y rellena sus selectores. Con `conservar`, cada selector
// se queda en el año que tenía elegido: es para volver a pedirla después de
// crear movimientos en un año que todavía no estaba en la lista.
async function cargarAnios(conservar = false) {
  ANIOS = await api('/api/anios');
  if (!ANIOS.length) ANIOS = [HOY.getFullYear()];
  const llenar = (sel, conTodos) => {
    const s = $(sel);
    const previo = s.value;
    s.innerHTML = (conTodos ? '<option value="">Todos los años</option>' : '') +
      ANIOS.map((a) => `<option value="${a}">${a}</option>`).join('');
    // Arranca en el año actual (la lista incluye también el siguiente, para planear)
    const actual = HOY.getFullYear();
    const sigue = conservar && [...s.options].some((o) => o.value === previo);
    s.value = sigue ? previo : String(ANIOS.includes(actual) ? actual : ANIOS[0]);
  };
  llenar('#res-anio'); llenar('#mov-anio', true); llenar('#deu-anio'); llenar('#men-anio');
}

async function iniciar() {
  const sesion = await api('/api/sesion');
  $('#usuario-actual').textContent = sesion.nombre || sesion.usuario || '';
  $('#admin-acceso').classList.toggle('oculto', !sesion.es_admin);
  HOY_BOGOTA = sesion.hoy || null; // la fecha de hoy según el servidor
  MODULOS_ACTIVOS = new Set(sesion.modulos || []);
  aplicarModulos();
  franjasCargadas = false; // recargar el arqueo del usuario que entra
  await cargarAjustes();  // gasolina diaria y factor de fin de semana
  for (const arrancar of AL_INICIAR) await arrancar(sesion);
  await cargarAnios();
  $('#mov-mes').innerHTML = '<option value="">Todos los meses</option>' +
    MESES.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
  $('#men-mes').innerHTML = MESES.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
  $('#men-mes').value = String(HOY.getMonth() + 1);
  $('#form-mov [name=mes]').innerHTML = MESES.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
  document.querySelectorAll('dialog button[value="cancelar"]')
    .forEach((b) => b.setAttribute('formnovalidate', ''));
  cargarResumen();
}
