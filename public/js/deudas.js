'use strict';
/* global CARGADORES, $, ANIOS, api, confirmar, esc, fmt, chipEstado, iconoNota, numeroDinero, ponerDinero */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ============================================================= DEUDAS
async function cargarDeudas() {
  const filas = await api('/api/deudas?anio=' + $('#deu-anio').value);
  const cuerpo = $('#tabla-deudas tbody');
  cuerpo.innerHTML = filas.length ? filas.map((d) => `
    <tr data-id="${d.id}">
      <td>${esc(d.acreedor)}${iconoNota(d.nota)}</td>
      <td class="num">${fmt(d.monto_total)}</td>
      <td class="num">${fmt(d.saldo)}</td>
      <td>${chipEstado(d.estado)}</td>
      <td><div class="acciones"><button data-accion="editar" title="Editar">✏️</button></div></td>
      <td><div class="acciones"><button data-accion="eliminar" title="Eliminar">🗑️</button></div></td>
    </tr>`).join('')
    : '<tr><td colspan="6" class="vacio">Sin deudas registradas este año</td></tr>';
  $('#tabla-deudas tfoot').innerHTML = filas.length ? `
    <tr><td>Total</td><td class="num">${fmt(filas.reduce((s, d) => s + d.monto_total, 0))}</td>
    <td class="num">${fmt(filas.reduce((s, d) => s + d.saldo, 0))}</td><td colspan="3"></td></tr>` : '';
  cuerpo.dataset.filas = JSON.stringify(filas);
}
$('#deu-anio').addEventListener('change', cargarDeudas);

const dlgDeuda = $('#dlg-deuda');
let deudaEditando = null;

$('#btn-nueva-deuda').addEventListener('click', () => {
  deudaEditando = null;
  $('#dlg-deuda-titulo').textContent = 'Nueva deuda';
  const f = $('#form-deuda');
  f.reset();
  f.anio.value = $('#deu-anio').value || ANIOS[0];
  dlgDeuda.showModal();
});

$('#tabla-deudas tbody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const id = parseInt(btn.closest('tr').dataset.id, 10);
  const fila = JSON.parse($('#tabla-deudas tbody').dataset.filas).find((d) => d.id === id);
  if (btn.dataset.accion === 'eliminar') {
    if (await confirmar(`¿Eliminar la deuda con "${fila.acreedor}"?`, { peligro: true, ok: 'Eliminar' })) {
      await api('/api/deudas/' + id, { method: 'DELETE' });
      cargarDeudas();
    }
    return;
  }
  deudaEditando = id;
  $('#dlg-deuda-titulo').textContent = 'Editar deuda';
  const f = $('#form-deuda');
  f.anio.value = fila.anio; f.acreedor.value = fila.acreedor;
  ponerDinero(f.monto_total, fila.monto_total); ponerDinero(f.saldo, fila.saldo);
  f.estado.value = fila.estado || 'PDT'; f.nota.value = fila.nota || '';
  dlgDeuda.showModal();
});

$('#form-deuda').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgDeuda.close(); return; }
  if (!e.target.reportValidity()) return;
  const f = e.target;
  const datos = {
    anio: +f.anio.value, acreedor: f.acreedor.value, monto_total: numeroDinero(f.monto_total.value),
    saldo: numeroDinero(f.saldo.value), estado: f.estado.value, nota: f.nota.value || null,
  };
  if (deudaEditando) await api('/api/deudas/' + deudaEditando, { method: 'PUT', body: JSON.stringify(datos) });
  else await api('/api/deudas', { method: 'POST', body: JSON.stringify(datos) });
  dlgDeuda.close();
  cargarDeudas();
});

// Cada módulo se apunta solo en el registro de core.js: así el despachador de
// pestañas no tiene que conocerlos de antemano.
CARGADORES.deudas = cargarDeudas;
