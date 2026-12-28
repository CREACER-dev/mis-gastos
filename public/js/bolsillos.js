'use strict';
/* global $, AL_INICIAR, HOY_BOGOTA, MESES, MODULOS_ACTIVOS, api, confirmar, esc, fmt, toast, numeroDinero, ponerDinero,
   aplicarModulos, abrirModulos, cargarMovimientos, cargarResumen, cargarMensajeria, cuantos, enumerar, describir,
   terminarAccion, post, franjasCache, mesArqueo, movActual, parcialesActuales, dlgModulos */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ============================================================= PLATA POR BOLSILLOS
// Llevar la cuenta de dónde sale la plata de cada gasto. Funcionalidad opcional
// (➕) que cada cuenta enciende con su punto de partida. Las reglas las hace
// cumplir el servidor (src/bolsillos.js); aquí está lo que se ve:
//   - la ventana «¿De dónde salió la plata?» al marcar un gasto como OK;
//   - cuánto queda de cada ingreso y de dónde salió cada gasto, en Movimientos;
//   - lo pagado con la plata de un bolsillo, y cómo pasar un pago a otro;
//   - la tarjeta «Disponible» y el cuadro «¿Dónde tengo la plata?» de Mensajería;
//   - el punto de partida.
// Las demás pantallas llaman a estas funciones solo si conBolsillos(); para
// quien no la tiene activa, todo se ve y funciona como siempre.

const MODULO_BOLSILLOS = 'bolsillos';
const MEDIO_PESO = 0.5; // los montos son pesos enteros
let BOLSILLOS = { activo: false, desde: null, lista: [] }; // lo que dice GET /api/bolsillos

const conBolsillos = () => MODULOS_ACTIVOS.has(MODULO_BOLSILLOS);
const claveBolsillo = (b) => `${b.origen}:${b.origen_id}`;
const bolsilloDe = (origen, origenId) =>
  BOLSILLOS.lista.find((b) => b.origen === origen && b.origen_id === origenId) || null;
const mesDeHoy = () => (HOY_BOGOTA
  ? { anio: +HOY_BOGOTA.slice(0, 4), mes: +HOY_BOGOTA.slice(5, 7) }
  : { anio: new Date().getFullYear(), mes: new Date().getMonth() + 1 });
// "2026-12-08" -> "8 dic"
const fechaCorta = (f) => (/^\d{4}-\d{2}-\d{2}$/.test(f || '')
  ? `${+f.slice(8)} ${MESES[+f.slice(5, 7) - 1].slice(0, 3).toLowerCase()}` : '');

async function cargarBolsillos() {
  if (!conBolsillos()) {
    BOLSILLOS = { activo: false, desde: null, lista: [] };
    return BOLSILLOS;
  }
  const r = await api('/api/bolsillos');
  BOLSILLOS = { activo: !!r.activo, desde: r.desde, lista: r.bolsillos || [] };
  return BOLSILLOS;
}
// Al entrar se piden sin esperarlos: no deben alargar el arranque de la app, y
// cada pantalla que los usa los vuelve a pedir antes de pintarse.
AL_INICIAR.push(() => { cargarBolsillos().catch(() => {}); });

// "Mensajería de diciembre" · "Nómina" (con su mes, si no es el que se está mirando)
function nombreBolsillo(b, mesQueSeMira = null) {
  const mes = MESES[b.mes - 1].toLowerCase();
  if (b.origen === 'mensajeria') return `Mensajería de ${mes}`;
  const deOtroMes = mesQueSeMira && (mesQueSeMira.anio !== b.anio || mesQueSeMira.mes !== b.mes);
  return deOtroMes ? `${b.nombre} (${mes})` : b.nombre;
}
// Lo mismo en corto, para la línea pequeña de cada fila: el mes solo si es otro
function nombreCortoBolsillo(b, mesQueSeMira) {
  const base = b.origen === 'mensajeria' ? 'Mensajería' : b.nombre;
  const deOtroMes = mesQueSeMira.anio !== b.anio || mesQueSeMira.mes !== b.mes;
  return deOtroMes ? `${base} (${MESES[b.mes - 1].slice(0, 3).toLowerCase()})` : base;
}

// ------------------------------------------------------------- en Movimientos
// La línea pequeña bajo el concepto: cuánto queda de un ingreso recibido, o de
// qué bolsillo salió un gasto pagado.
function subBolsillo(m) {
  if (!BOLSILLOS.activo) return '';
  if (m.tipo === 'ingreso') {
    const b = m.virtual ? bolsilloDe('mensajeria', m.anio * 100 + m.mes) : bolsilloDe('ingreso', m.id);
    if (!b) return '';
    const enRojo = b.disponible < -MEDIO_PESO;
    const queda = enRojo ? `en rojo: ${fmt(b.disponible)}` : `queda ${fmt(b.disponible)}`;
    return `<span class="m-desglose m-bolsillo ${enRojo ? 'negativo' : ''}" data-accion="bolsillo"
      data-origen="${b.origen}" data-origen-id="${b.origen_id}"
      title="Recibido ${fmt(b.recibido)}, usado en pagos ${fmt(b.usado)} — clic para ver qué se pagó con esta plata">${queda}${
      m.virtual && b.usado > MEDIO_PESO ? ` · usado ${fmt(b.usado)}` : ''}</span>`;
  }
  // Un gasto con desglose ya trae su línea ("queda… · gastado…"): el origen de cada abono se ve al abrirlo
  const pagos = m.pagos || [];
  if (m.estado !== 'OK' || !pagos.length || m.parciales) return '';
  const nombres = [...new Set(pagos.map((p) => {
    const b = bolsilloDe(p.origen, p.origen_id);
    return b ? nombreCortoBolsillo(b, m) : 'otro bolsillo';
  }))];
  const detalle = pagos.map((p) => {
    const b = bolsilloDe(p.origen, p.origen_id);
    return `${fmt(p.monto)} de ${b ? nombreBolsillo(b, m) : 'otro bolsillo'}, el ${fechaCorta(p.fecha)}`;
  }).join(' · ');
  // con varios bolsillos los nombres no caben en la fila: van en el título
  return `<span class="m-origen" title="${esc(detalle)}">de ${
    nombres.length > 1 ? `${nombres.length} bolsillos` : esc(nombres[0])} · ${fechaCorta(pagos[pagos.length - 1].fecha)}</span>`;
}

// El bloque bajo el total de ingresos de un mes: lo recibido, lo usado y lo disponible
function bloqueBolsillos(anio, mes, ingresos) {
  if (!BOLSILLOS.activo || !BOLSILLOS.desde || anio * 100 + mes < BOLSILLOS.desde) return '';
  const delMes = BOLSILLOS.lista.filter((b) => b.anio === anio && b.mes === mes);
  const hoy = mesDeHoy();
  const esEsteMes = hoy.anio === anio && hoy.mes === mes;
  const porRecibir = ingresos.filter((m) => !m.virtual && m.estado === 'PDT').reduce((s, m) => s + m.monto, 0);
  if (!delMes.length && !esEsteMes) return '';
  const recibido = delMes.reduce((s, b) => s + b.recibido, 0);
  const usado = delMes.reduce((s, b) => s + b.usado, 0);
  const disponible = recibido - usado;
  const deOtros = BOLSILLOS.lista.filter((b) => !delMes.includes(b)).reduce((s, b) => s + b.disponible, 0);
  const notas = [
    porRecibir > MEDIO_PESO ? `Por recibir: ${fmt(porRecibir)}` : '',
    esEsteMes && Math.abs(deOtros) > MEDIO_PESO ? `De otros meses te quedan ${fmt(deOtros)}` : '',
  ].filter(Boolean);
  return `<div class="bolsillo-bloque">
    <div class="bolsillo-bloque-titulo">💼 Plata de ${MESES[mes - 1].toLowerCase()}</div>
    <div class="bolsillo-linea"><span>${esEsteMes ? 'Recibido hasta hoy' : 'Recibido'}</span><b>${fmt(recibido)}</b></div>
    <div class="bolsillo-linea"><span>Usado en pagos</span><b>− ${fmt(usado)}</b></div>
    <div class="bolsillo-linea total"><span>Disponible</span><b class="${disponible < -MEDIO_PESO ? 'negativo' : 'positivo'}">${fmt(disponible)}</b></div>
    ${notas.length ? `<div class="bolsillo-notas">${notas.join('<br>')}</div>` : ''}
  </div>`;
}

// ------------------------------------------------------------- ¿de dónde salió la plata?
// La ventana de pago. Se toca el bolsillo del que salió la plata; si no le
// alcanza, se lleva todo lo que tiene y se toca otro para el resto.
const dlgPago = $('#dlg-pago');
const formPago = $('#form-pago');
const btnPago = $('#pago-ok');
let pago = null;       // lo que se está pidiendo: { monto, unoSolo, elegidos, opciones, mes, resolver }
let tempPago = null;
let pagoArmado = false; // el botón de aceptar arranca apagado un instante (ver confirmar() en core.js)

function repartoDePago() {
  let resta = pago.monto;
  const partes = [];
  for (const k of pago.elegidos) {
    const b = pago.opciones.find((x) => claveBolsillo(x) === k);
    const toma = Math.min(b.disponible, resta);
    if (toma > MEDIO_PESO) partes.push({ b, monto: toma });
    resta -= toma;
  }
  return { partes, resta: Math.max(0, resta) };
}

function pintarPago() {
  const { partes, resta } = repartoDePago();
  const tomado = new Map(partes.map((p) => [claveBolsillo(p.b), p.monto]));
  const total = pago.opciones.reduce((s, b) => s + b.disponible, 0);
  const alcanzaAlguno = pago.opciones.some((b) => b.disponible + MEDIO_PESO >= pago.monto);
  $('#pago-opciones').innerHTML = pago.opciones.map((b) => {
    const k = claveBolsillo(b);
    const elegido = pago.elegidos.includes(k);
    const corto = pago.unoSolo && b.disponible + MEDIO_PESO < pago.monto;
    let detalle = `Disponible ${fmt(b.disponible)}`;
    if (elegido) detalle = `Salen ${fmt(tomado.get(k) || 0)} · le quedan ${fmt(b.disponible - (tomado.get(k) || 0))}`;
    else if (corto) detalle += ' · no alcanza';
    return `<button type="button" class="pago-opcion${elegido ? ' elegida' : ''}" data-clave="${k}"
        aria-pressed="${elegido}" ${corto ? 'disabled' : ''}>
      <span class="pago-nombre">${b.origen === 'mensajeria' ? '🛵 ' : ''}${esc(nombreBolsillo(b, pago.mes))}</span>
      <span class="pago-detalle">${detalle}</span>
    </button>`;
  }).join('');

  const enRojo = BOLSILLOS.lista.filter((b) => b.disponible < -MEDIO_PESO);
  let estado = '';
  if (!pago.opciones.length) {
    estado = 'Todavía no tienes plata recibida. Marca como recibido (OK) el ingreso con el que pagaste, ' +
      'o registra lo que produjiste. Si fue plata prestada, regístrala primero como ingreso.';
  } else if (pago.unoSolo && !alcanzaAlguno) {
    estado = `Ningún bolsillo alcanza solo para ${fmt(pago.monto)}. Para repartir entre varios, hazlo de a un gasto.`;
  } else if (total + MEDIO_PESO < pago.monto) {
    estado = `Entre todos tus bolsillos hay ${fmt(total)} y hay que cubrir ${fmt(pago.monto)}: no alcanza. ` +
      'Falta registrar el ingreso con el que lo pagaste; si solo pagaste una parte, anótala como abono.';
  } else if (pago.elegidos.length && resta > MEDIO_PESO) {
    estado = `Faltan ${fmt(resta)}: toca de dónde sale el resto.`;
  }
  if (enRojo.length) {
    estado += `${estado ? ' ' : ''}${enumerar(enRojo.map((b) => nombreBolsillo(b, pago.mes)))} ${
      enRojo.length === 1 ? 'está' : 'están'} en rojo: no se puede pagar con esa plata hasta que entre más.`;
  }
  $('#pago-estado').textContent = estado;
  btnPago.disabled = !pagoArmado || !pago.elegidos.length || resta > MEDIO_PESO;
}

// Pide de qué bolsillo(s) sale un pago. Devuelve { pagos, fecha }, { cerrar: true }
// (si se ofreció «cerrar en lo pagado») o null si se canceló.
//   unoSolo:  un único bolsillo que alcance para todo (varios gastos a la vez, mover un pago)
//   cerrarEn: lo abonado, para ofrecer dejar el gasto en eso en vez de pagar el resto
//   mes:      { anio, mes } del gasto, para nombrar los bolsillos de otros meses
async function pedirPago({ mensaje, monto, ok = 'Marcar OK', unoSolo = false, cerrarEn = null, mes = null,
  conFecha = true, etiquetaFecha = 'Pagado el', sinEste = null }) {
  await cargarBolsillos();
  pago = {
    monto, unoSolo, mes, elegidos: [],
    opciones: BOLSILLOS.lista.filter((b) => b.disponible > MEDIO_PESO && claveBolsillo(b) !== sinEste),
  };
  $('#pago-msg').textContent = mensaje;
  btnPago.textContent = ok;
  $('#pago-fecha').classList.toggle('oculto', !conFecha);
  $('#pago-fecha-etiqueta').textContent = etiquetaFecha;
  formPago.fecha.max = HOY_BOGOTA || '';
  formPago.fecha.value = HOY_BOGOTA || '';
  const cerrar = $('#pago-cerrar');
  cerrar.classList.toggle('oculto', cerrarEn === null);
  if (cerrarEn !== null) cerrar.textContent = `Cerrar en lo pagado (${fmt(cerrarEn)})`;
  clearTimeout(tempPago);
  pagoArmado = false;
  tempPago = setTimeout(() => { pagoArmado = true; if (pago) pintarPago(); }, 400);
  pintarPago();
  dlgPago.showModal();
  $('#pago-no').focus(); // como en las confirmaciones: Enter no acepta por descuido
  return new Promise((res) => { pago.resolver = res; });
}

function cerrarPago(valor) {
  const actual = pago;
  pago = null;
  clearTimeout(tempPago);
  if (dlgPago.open) dlgPago.close();
  if (actual && actual.resolver) actual.resolver(valor);
}

$('#pago-opciones').addEventListener('click', (e) => {
  const opcion = e.target.closest('.pago-opcion');
  if (!opcion || opcion.disabled || !pago) return;
  const k = opcion.dataset.clave;
  if (pago.elegidos.includes(k)) pago.elegidos = pago.elegidos.filter((x) => x !== k);
  // Si lo elegido ya alcanza, tocar otro es cambiar de bolsillo; si no, es completar con ese
  else if (pago.unoSolo || repartoDePago().resta <= MEDIO_PESO) pago.elegidos = [k];
  else pago.elegidos.push(k);
  pintarPago();
});
formPago.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar' || !pago) { cerrarPago(null); return; }
  const { partes, resta } = repartoDePago();
  if (!partes.length || resta > MEDIO_PESO) return;
  cerrarPago({
    pagos: partes.map((p) => ({ origen: p.b.origen, origen_id: p.b.origen_id, monto: p.monto })),
    fecha: formPago.fecha.value || null,
  });
});
$('#pago-cerrar').addEventListener('click', () => cerrarPago({ cerrar: true }));
dlgPago.addEventListener('close', () => cerrarPago(null)); // Esc u otro cierre

// ------------------------------------------------------------- lo pagado con un bolsillo
const dlgBolsillo = $('#dlg-bolsillo');
let bolsilloAbierto = null; // { origen, origenId, aviso }
let pagosDelBolsillo = [];

async function pintarBolsillo() {
  const { origen, origenId, aviso } = bolsilloAbierto;
  [pagosDelBolsillo] = await Promise.all([
    api(`/api/bolsillos/pagos?origen=${origen}&origen_id=${origenId}`), cargarBolsillos()]);
  const b = bolsilloDe(origen, origenId);
  $('#dlg-bolsillo-titulo').textContent = b
    ? `${b.origen === 'mensajeria' ? '🛵 Mensajería' : b.nombre} — ${MESES[b.mes - 1]} ${b.anio}` : 'Bolsillo';
  $('#dlg-bolsillo-aviso').textContent = aviso || '';
  $('#dlg-bolsillo-aviso').classList.toggle('oculto', !aviso);
  const enRojo = b && b.disponible < -MEDIO_PESO;
  $('#dlg-bolsillo-resumen').innerHTML = b ? `
    <div class="pres-linea"><span>${b.origen === 'mensajeria' ? 'Neto del mes' : 'Recibido'}</span><b>${fmt(b.recibido)}</b></div>
    <div class="pres-linea"><span>Usado en pagos</span><b>${fmt(b.usado)}</b></div>
    <div class="pres-linea destacada ${enRojo ? 'negativo' : 'positivo'}">
      <span>${enRojo ? 'En rojo por' : 'Queda'}</span><b>${fmt(Math.abs(b.disponible))}</b></div>` : '';
  $('#dlg-bolsillo-lista').innerHTML = pagosDelBolsillo.length
    ? pagosDelBolsillo.map((p) => `
        <div class="bolsillo-pago">
          <span class="detalle-monto">${fmt(p.monto)}</span>
          <span class="detalle-concepto">${esc(p.concepto)}${p.abono ? ` · ${esc(p.abono)}` : ''}${
            b && (p.anio !== b.anio || p.mes !== b.mes) ? ` (${MESES[p.mes - 1].toLowerCase()})` : ''} · ${fechaCorta(p.fecha)}</span>
          <button type="button" class="enlace" data-mover="${p.id}" title="Pasar este pago a otro bolsillo">Mover</button>
        </div>`).join('')
    : '<div class="mov-vacio-col">Todavía no se ha pagado nada con esta plata.</div>';
}

async function abrirBolsillo(origen, origenId, aviso = '') {
  bolsilloAbierto = { origen, origenId, aviso };
  await pintarBolsillo();
  if (!dlgBolsillo.open) dlgBolsillo.showModal();
}

$('#btn-bolsillo-cerrar').addEventListener('click', () => dlgBolsillo.close());
$('#dlg-bolsillo-lista').addEventListener('click', async (e) => {
  const boton = e.target.closest('[data-mover]');
  if (!boton) return;
  const p = pagosDelBolsillo.find((x) => x.id === +boton.dataset.mover);
  if (!p) return;
  const r = await pedirPago({
    mensaje: `¿A qué bolsillo pasas el pago de ${fmt(p.monto)} de "${p.concepto}"?`, monto: p.monto,
    ok: 'Mover', unoSolo: true, conFecha: false, sinEste: `${bolsilloAbierto.origen}:${bolsilloAbierto.origenId}`,
  });
  if (!r) return;
  const destino = r.pagos[0];
  await api('/api/pagos/' + p.id, { method: 'PUT', body: JSON.stringify({ origen: destino.origen, origen_id: destino.origen_id }) });
  toast('Pago movido');
  await pintarBolsillo();
  cargarMovimientos();
});

// Un ingreso con el que ya se pagó algo no puede volver a PDT ni eliminarse.
// En vez de un aviso suelto, se muestra con qué pagos está comprometido, que
// es justo donde se pueden mover. Devuelve true si lo impidió.
async function impedirPorPagos(fila, queNoSePuede) {
  const b = bolsilloDe('ingreso', fila.id);
  if (!b || b.usado <= MEDIO_PESO) return false;
  await abrirBolsillo('ingreso', fila.id,
    `No se puede ${queNoSePuede}: con esta plata ya pagaste ${fmt(b.usado)}. ` +
    'Pasa esos pagos a otro bolsillo con «Mover», o devuelve esos gastos a PDT, y vuelve a intentarlo.');
  return true;
}

// ------------------------------------------------------------- OK y PDT de un movimiento
// Lo llama movimientos.js al tocar el chip de estado, en vez de la confirmación de siempre
async function cambiarEstadoConBolsillos(fila) {
  await cargarBolsillos();
  const cual = `"${fila.concepto}" de ${MESES[fila.mes - 1]} ${fila.anio} (${fmt(fila.monto)})`;
  const enviar = (cuerpo) => api(`/api/movimientos/${fila.id}/estado`, { method: 'PUT', body: JSON.stringify(cuerpo) });
  const aPdt = { ok: 'Volver a PDT', peligro: true, retardo: 400 };

  if (fila.tipo === 'ingreso') {
    if (fila.estado === 'PDT') {
      if (!(await confirmar(`¿Marcar ${cual} como OK (recibido)? Desde ahí es plata disponible para pagar gastos.`,
        { ok: 'Marcar OK', retardo: 400 }))) return;
      await enviar({ estado: 'OK' });
    } else {
      if (await impedirPorPagos(fila, 'devolver a PDT')) return;
      const eraBolsillo = !!bolsilloDe('ingreso', fila.id);
      if (!(await confirmar(`¿Devolver ${cual} a PDT (pendiente)?${eraBolsillo ? ' Deja de contar como plata disponible.' : ''}`, aPdt))) return;
      await enviar({ estado: 'PDT' });
    }
  } else if (fila.estado === 'OK') {
    const pagos = fila.pagos || [];
    const nombres = [...new Set(pagos.map((p) => {
      const b = bolsilloDe(p.origen, p.origen_id);
      return b ? nombreBolsillo(b, fila) : 'su bolsillo';
    }))];
    const vuelve = pagos.length
      ? ` ${fmt(pagos.reduce((s, p) => s + p.monto, 0))} vuelven a ${enumerar(nombres)}.` : '';
    if (!(await confirmar(`¿Devolver ${cual} a PDT (pendiente)?${vuelve}`, aPdt))) return;
    await enviar({ estado: 'PDT' });
  } else {
    const abonado = fila.gastado || 0;
    const resto = fila.monto - abonado;
    if (resto < -MEDIO_PESO) {
      // más abonado que el monto: solo puede quedar en lo que de verdad se pagó
      if (!(await confirmar(`"${fila.concepto}" lleva abonados ${fmt(abonado)}, más que su monto (${fmt(fila.monto)}). ` +
        `Para marcarlo OK queda en ${fmt(abonado)}. ¿Marcarlo así?`, { ok: 'Marcar OK', retardo: 400 }))) return;
      await enviar({ estado: 'OK', cerrar: true });
    } else if (resto <= MEDIO_PESO) {
      if (!(await confirmar(`¿Marcar ${cual} como OK (pagado)?${abonado > MEDIO_PESO ? ' Ya está cubierto por sus abonos.' : ''}`,
        { ok: 'Marcar OK', retardo: 400 }))) return;
      await enviar({ estado: 'OK' });
    } else {
      const r = await pedirPago({
        mensaje: abonado > MEDIO_PESO
          ? `¿Marcar "${fila.concepto}" de ${MESES[fila.mes - 1]} ${fila.anio} como OK (pagado)? Lleva abonados ${fmt(abonado)} de ${fmt(fila.monto)}: faltan ${fmt(resto)}.`
          : `¿Marcar ${cual} como OK (pagado)?`,
        monto: resto, mes: fila, cerrarEn: abonado > MEDIO_PESO ? abonado : null,
      });
      if (!r) return;
      await enviar(r.cerrar ? { estado: 'OK', cerrar: true } : { estado: 'OK', pagos: r.pagos, fecha: r.fecha });
    }
  }
  cargarMovimientos();
}

// Al eliminar un gasto pagado, su plata vuelve a los bolsillos: que la confirmación lo diga
const notaAlEliminar = (fila) => (fila.tipo === 'gasto' && ((fila.pagos || []).length || fila.parciales)
  ? ' La plata con la que se pagó vuelve a su bolsillo.' : '');

// Un gasto que se crea ya pagado: antes de guardarlo se pide de dónde salió.
// Completa `datos` con los pagos; devuelve false si se canceló.
async function pedirPagoAlCrear(datos) {
  if (datos.tipo !== 'gasto' || datos.estado !== 'OK' || datos.monto <= MEDIO_PESO) return true;
  const r = await pedirPago({
    mensaje: `"${datos.concepto}" (${fmt(datos.monto)}) queda ya pagado.`, monto: datos.monto, ok: 'Guardar pagado',
    mes: datos,
  });
  if (!r) return false;
  datos.pagos = r.pagos;
  datos.fecha = r.fecha;
  return true;
}

// ------------------------------------------------------------- abonos (gastos parciales)
// Cada abono sale de un bolsillo, y mientras el gasto está en OK no se tocan.
const esHistorico = (mov) => !BOLSILLOS.desde || mov.anio * 100 + mov.mes < BOLSILLOS.desde;
// ¿Están congelados los abonos de este gasto? (en OK y dentro de la cuenta)
const abonosCongelados = (mov) => BOLSILLOS.activo && mov.estado === 'OK' &&
  (!esHistorico(mov) || (mov.pagos || []).length > 0 || parcialesActuales.some((x) => x.origen));
const origenDelAbono = (x) => {
  const b = x.origen ? bolsilloDe(x.origen, x.origen_id) : null;
  return b ? ` · de ${esc(nombreBolsillo(b, movActual))}` : '';
};

// Lo llama movimientos.js al abrir el formulario de un abono (item = el que se edita, o null)
function prepararBolsilloDelAbono(item) {
  const caja = $('#parcial-bolsillo');
  const lista = $('#form-parcial').bolsillo;
  // un abono de antes de activar, en un gasto histórico, se edita como siempre
  const libre = !BOLSILLOS.activo || (item && !item.origen && esHistorico(movActual));
  caja.classList.toggle('oculto', libre);
  lista.required = !libre;
  if (libre) { lista.innerHTML = ''; return; }
  const actual = item && item.origen ? `${item.origen}:${item.origen_id}` : '';
  lista.innerHTML = '<option value="">Elige el bolsillo…</option>' + BOLSILLOS.lista
    .filter((b) => b.disponible > MEDIO_PESO || claveBolsillo(b) === actual)
    .map((b) => `<option value="${claveBolsillo(b)}">${esc(nombreBolsillo(b, movActual))} — disponible ${fmt(b.disponible)}</option>`)
    .join('');
  lista.value = actual;
}
function bolsilloDelAbono() {
  const valor = $('#form-parcial').bolsillo.value;
  if (!BOLSILLOS.activo || !valor) return {};
  const [origen, id] = valor.split(':');
  return { origen, origen_id: +id };
}

// ------------------------------------------------------------- varios a la vez
// Lo llama seleccion.js en vez de su confirmación, con la funcionalidad activa.
// `cambian` son las filas seleccionadas que de verdad cambian de estado.
async function marcarVariosConBolsillos(estado, cambian, yaEstaban) {
  await cargarBolsillos();
  const n = cambian.length;
  const resumen = describir(cambian) + (yaEstaban
    ? ` (${yaEstaban === 1 ? 'Otro ya está' : `Otros ${yaEstaban} ya están`} en ${estado}.)` : '');
  const cuerpo = { ids: cambian.map((m) => m.id), cambios: { estado } };

  if (estado === 'PDT') {
    const usados = cambian.filter((m) => m.tipo === 'ingreso' && (bolsilloDe('ingreso', m.id) || {}).usado > MEDIO_PESO);
    if (usados.length) {
      toast(`No se pueden devolver a PDT: con ${enumerar(usados.slice(0, 3).map((m) => `"${m.concepto}"`))} ya pagaste gastos. ` +
        'Toca «queda…» en ese ingreso para mover esos pagos.', 'error');
      return;
    }
    const conPago = cambian.filter((m) => (m.pagos || []).length).length;
    const pregunta = `¿Devolver a PDT ${cuantos(n, 'movimiento', 'movimientos')}? ${resumen}` +
      (conPago ? ' La plata con la que se pagaron vuelve a sus bolsillos.' : '');
    if (!(await confirmar(pregunta, { ok: `Volver ${n} a PDT`, peligro: true, retardo: 400 }))) return;
  } else {
    const gastos = cambian.filter((m) => m.tipo === 'gasto');
    const excedidos = gastos.filter((m) => m.monto - (m.gastado || 0) < -MEDIO_PESO);
    if (excedidos.length) {
      toast(`${enumerar(excedidos.slice(0, 3).map((m) => `"${m.concepto}"`))} ${excedidos.length === 1 ? 'lleva' : 'llevan'} ` +
        'abonos por más que su monto: márcalo desde su fila.', 'error');
      return;
    }
    const total = gastos.reduce((s, m) => s + Math.max(0, m.monto - (m.gastado || 0)), 0);
    const pregunta = `¿Marcar como OK ${cuantos(n, 'movimiento', 'movimientos')}? ${resumen}`;
    if (total > MEDIO_PESO) {
      const r = await pedirPago({
        mensaje: `${pregunta} Hay que pagar ${fmt(total)}, con un solo bolsillo.`, monto: total,
        ok: `Marcar ${n} en OK`, unoSolo: true,
      });
      if (!r) return;
      cuerpo.pago = { origen: r.pagos[0].origen, origen_id: r.pagos[0].origen_id };
      cuerpo.fecha = r.fecha;
    } else if (!(await confirmar(pregunta, { ok: `Marcar ${n} en OK`, retardo: 400 }))) {
      return;
    }
  }
  const r = await api('/api/movimientos/lote/editar', post(cuerpo));
  toast(`${cuantos(r.cambiados, 'movimiento quedó', 'movimientos quedaron')} en ${estado}`);
  terminarAccion();
}

// Antes de eliminar varios: los ingresos con pagos no se pueden ir. true = se impidió.
function impedirBorradoDeVarios(filas) {
  const usados = filas.filter((m) => m.tipo === 'ingreso' && (bolsilloDe('ingreso', m.id) || {}).usado > MEDIO_PESO);
  if (!usados.length) return false;
  toast(`No se pueden eliminar: con ${enumerar(usados.slice(0, 3).map((m) => `"${m.concepto}"`))} ya pagaste gastos. ` +
    'Toca «queda…» en ese ingreso para mover esos pagos.', 'error');
  return true;
}
// Cambiar el monto de varios no vale para los gastos ya pagados. true = se impidió.
function impedirMontoDeVarios(filas) {
  const pagados = filas.filter((m) => m.tipo === 'gasto' && m.estado === 'OK' && !esHistorico(m));
  if (!pagados.length) return false;
  toast(`${cuantos(pagados.length, 'ya está pagado', 'ya están pagados')}: cámbiales el monto uno por uno, o devuélvelos antes a PDT.`, 'error');
  return true;
}

// ------------------------------------------------------------- en Mensajería
// La quinta tarjeta: lo que queda de la plata de mensajería del mes tras los pagos
function tarjetaDisponible(anio, mes, neto) {
  const periodo = anio * 100 + mes;
  if (!BOLSILLOS.activo || !BOLSILLOS.desde || periodo < BOLSILLOS.desde) return '';
  const b = bolsilloDe('mensajeria', periodo);
  const usado = b ? b.usado : 0;
  const queda = neto - usado;
  return `<button type="button" class="tarjeta tarjeta-accion" data-bolsillo="${periodo}"
      title="Clic para ver qué se ha pagado con la plata de mensajería de este mes">
    <div class="etiqueta">💼 Disponible</div>
    <div class="valor ${queda < -MEDIO_PESO ? 'negativo' : 'positivo'}">${fmt(queda)}</div>
    <div class="detalle">${usado > MEDIO_PESO ? `Ingreso neto − ${fmt(usado)} usados en pagos` : 'Aún no has pagado nada con esta plata'}</div>
  </button>`;
}
$('#men-totales').addEventListener('click', (e) => {
  const tarjeta = e.target.closest('[data-bolsillo]');
  if (tarjeta) abrirBolsillo('mensajeria', +tarjeta.dataset.bolsillo);
});

// El cuadro «¿Dónde tengo la plata?»: lo que hay en mano contra lo que debería
// quedar en TODOS los bolsillos. Lo llama mensajeria.js en vez de su versión.
function pintarArqueoConBolsillos() {
  const total = franjasCache.reduce((s, f) => s + f.monto, 0);
  const periodo = +$('#men-anio').value * 100 + mesArqueo;
  const delMes = bolsilloDe('mensajeria', periodo);
  const otros = BOLSILLOS.lista.filter((b) => b !== delMes && Math.abs(b.disponible) >= 1);
  const debes = BOLSILLOS.lista.reduce((s, b) => s + b.disponible, 0);
  const desc = total - debes;
  const linea = (etiqueta, valor) =>
    `<div class="totales-linea"><span class="etiqueta">${etiqueta}</span><span class="valor">${valor}</span></div>`;
  const ver = (b) => `<button type="button" class="enlace" data-ver="${claveBolsillo(b)}">ver</button>`;
  let estado;
  if (Math.abs(desc) < MEDIO_PESO) {
    estado = `<div class="totales-linea balance"><span class="etiqueta">Estado</span>
      <span class="valor positivo">✓ Todo cuadra</span></div>`;
  } else if (desc > 0) {
    estado = `<div class="totales-linea balance"><span class="etiqueta">Te sobra</span>
      <span class="valor valor-sobra">${fmt(desc)}</span></div>
      <p class="arqueo-nota">Tienes más de lo que dicen tus registros. Si acabas de pagar algo, baja arriba lo que
        salió de cada lugar. Si es plata que entró y no anotaste:
        <button type="button" class="enlace" id="arqueo-ajuste" data-tipo="ingreso" data-monto="${desc}">registrarla como ingreso</button></p>`;
  } else {
    estado = `<div class="totales-linea balance"><span class="etiqueta">Te falta</span>
      <span class="valor negativo">${fmt(-desc)}</span></div>
      <p class="arqueo-nota">Tienes menos de lo que dicen tus registros. Si acabas de recibir algo, súbelo arriba en
        su lugar. Si es un gasto que no anotaste y no sabes cuál:
        <button type="button" class="enlace" id="arqueo-ajuste" data-tipo="gasto" data-monto="${-desc}">registrarlo como gasto</button></p>`;
  }
  $('#arqueo-resumen').innerHTML = linea('Total en mano', fmt(total)) +
    (delMes ? linea(`Neto de ${MESES[mesArqueo - 1].toLowerCase()}`, fmt(delMes.recibido)) +
      linea(`Usado en pagos ${delMes.usado > MEDIO_PESO ? ver(delMes) : ''}`, `− ${fmt(delMes.usado)}`) : '') +
    otros.map((b) => linea(`${esc(nombreBolsillo(b, { anio: +$('#men-anio').value, mes: mesArqueo }))}
      <small>· lo que queda</small> ${ver(b)}`, `${b.disponible < 0 ? '−' : '+'} ${fmt(Math.abs(b.disponible))}`)).join('') +
    linea('<b>Deberías tener</b>', fmt(debes)) + estado;
}

$('#arqueo-resumen').addEventListener('click', async (e) => {
  const ver = e.target.closest('[data-ver]');
  if (ver) {
    const [origen, id] = ver.dataset.ver.split(':');
    abrirBolsillo(origen, +id);
    return;
  }
  const ajuste = e.target.closest('#arqueo-ajuste');
  if (!ajuste) return;
  // El ajuste es lo que devuelve la cuenta a la realidad cuando el conteo no
  // coincide: se anota la diferencia como un movimiento de hoy, a la vista.
  const monto = Math.round(+ajuste.dataset.monto);
  const hoy = mesDeHoy();
  const base = { anio: hoy.anio, mes: hoy.mes, monto, estado: 'OK', nota: 'Diferencia entre lo que tenías y lo que decían tus registros' };
  if (ajuste.dataset.tipo === 'ingreso') {
    if (!(await confirmar(`¿Registrar ${fmt(monto)} como un ingreso de hoy? Queda en Movimientos como ` +
      '«Ajuste: plata sin registrar», ya recibido, y el cuadro vuelve a cuadrar.', { ok: 'Registrar ingreso', retardo: 400 }))) return;
    await api('/api/movimientos', post({ ...base, tipo: 'ingreso', concepto: 'Ajuste: plata sin registrar' }));
  } else {
    const r = await pedirPago({
      mensaje: `¿Registrar ${fmt(monto)} como un gasto de hoy? Queda en Movimientos como «Ajuste: gasto sin registrar». ` +
        'Elige de qué bolsillo falta esa plata.', monto, ok: 'Registrar gasto',
    });
    if (!r) return;
    await api('/api/movimientos', post({ ...base, tipo: 'gasto', concepto: 'Ajuste: gasto sin registrar', pagos: r.pagos, fecha: r.fecha }));
  }
  toast('Ajuste registrado');
  cargarMensajeria();
});

// ------------------------------------------------------------- punto de partida
// Se abre al activar la funcionalidad desde ➕. Con lo que se tiene hoy, lo ya
// recibido y lo ya pagado, sale el saldo inicial; y cada cosa ya pagada tiene
// que decir de qué bolsillo salió (viene sugerido).
const dlgArranque = $('#dlg-arranque');
const formArranque = $('#form-arranque');
let arranque = null; // { datos, filas, fondos, saldo }

function calcularArranque() {
  const d = arranque.datos;
  const texto = formArranque.en_mano.value.trim();
  arranque.listo = false;
  $('#arranque-ok').disabled = true;
  if (!texto) {
    $('#arranque-cuenta').innerHTML = '';
    $('#arranque-pagado-caja').classList.add('oculto');
    $('#arranque-error').textContent = '';
    return;
  }
  const enMano = numeroDinero(texto);
  const recibido = d.recibido.reduce((s, x) => s + x.monto, 0);
  const pagado = d.pagado.reduce((s, x) => s + x.monto, 0);
  const saldo = enMano + pagado - recibido;
  arranque.enMano = enMano;
  const mes = MESES[(d.periodo % 100) - 1].toLowerCase();
  const fila = (etiqueta, valor, clase = '') => `<div class="pres-linea ${clase}"><span>${etiqueta}</span><b>${valor}</b></div>`;
  $('#arranque-cuenta').innerHTML =
    fila('Tienes hoy', fmt(enMano)) +
    fila(`Ya pagaste desde ${mes}`, `+ ${fmt(pagado)}`) +
    fila(`Has recibido desde ${mes}`, `− ${fmt(recibido)}`) +
    (saldo >= -MEDIO_PESO
      ? fila('Arrancaste con (saldo inicial)', fmt(Math.max(0, saldo)), 'destacada positivo')
      : fila('Te faltan por explicar', fmt(-saldo), 'destacada negativo')) +
    `<p class="lote-nota">${saldo > MEDIO_PESO
      ? 'Ese saldo queda como un ingreso «Saldo inicial», ya recibido: es un bolsillo más.'
      : saldo < -MEDIO_PESO
        ? 'Tienes menos de lo que dicen tus registros. La diferencia queda como un gasto «Ajuste inicial: gastos sin registrar».'
        : 'Lo que tienes coincide con tus registros: arrancas sin saldo ni ajuste.'}${
      d.excedidos.length ? ` ${enumerar(d.excedidos.map((x) => `"${esc(x.concepto)}"`))} tenía abonado más que su monto: queda en lo abonado.` : ''}</p>`;

  // Con qué se cuenta: el saldo inicial (si lo hay) y lo recibido
  arranque.fondos = [
    ...(saldo > MEDIO_PESO ? [{ clave: 'inicial:0', origen: 'inicial', origen_id: 0, nombre: 'Saldo inicial', monto: saldo }] : []),
    ...d.recibido.map((r) => ({ ...r, clave: claveBolsillo(r), nombre: nombreBolsillo(r) })),
  ];
  // Qué hay que cubrir: lo ya pagado, y el ajuste si falta plata
  const anteriores = new Map((arranque.filas || []).map((f) => [f.clave, f.eleccion]));
  arranque.filas = [
    ...d.pagado.map((p) => ({ ...p, clave: `${p.movimiento_id}:${p.item_id === null ? '' : p.item_id}`,
      texto: p.concepto + (p.abono ? ` · ${p.abono}` : '') })),
    ...(saldo < -MEDIO_PESO ? [{ clave: 'ajuste:', movimiento_id: 'ajuste', item_id: null, monto: -saldo, texto: 'Ajuste inicial: gastos sin registrar' }] : []),
  ].map((f) => ({ ...f, eleccion: arranque.fondos.some((x) => x.clave === anteriores.get(f.clave)) ? anteriores.get(f.clave) : 'auto' }));
  pintarArranque();
}

// Reparte lo ya pagado entre los fondos: primero lo que el usuario fijó. Para lo
// demás se sugiere lo más simple: cada pago, del más grande al más chico, sale
// entero del bolsillo más lleno al que le alcance; solo si a ninguno le alcanza
// se reparte entre varios.
function repartirArranque() {
  const fondos = arranque.fondos.map((f) => ({ ...f, queda: Math.max(f.monto, 0) }));
  const porClave = new Map(fondos.map((f) => [f.clave, f]));
  let error = '';
  for (const fila of arranque.filas) {
    fila.partes = [];
    if (fila.eleccion === 'auto') continue;
    const f = porClave.get(fila.eleccion);
    if (f.queda + MEDIO_PESO < fila.monto) { error = error || `A ${f.nombre} le pusiste más de lo que tiene.`; continue; }
    f.queda -= fila.monto;
    fila.partes = [{ f, monto: fila.monto }];
  }
  const masLlenos = () => [...fondos].sort((a, b) => b.queda - a.queda);
  for (const fila of arranque.filas.filter((x) => x.eleccion === 'auto').sort((a, b) => b.monto - a.monto)) {
    const entero = masLlenos().find((f) => f.queda + MEDIO_PESO >= fila.monto);
    if (entero) {
      entero.queda -= fila.monto;
      fila.partes = [{ f: entero, monto: fila.monto }];
      continue;
    }
    let resta = fila.monto;
    for (const f of masLlenos()) {
      if (resta <= MEDIO_PESO) break;
      const toma = Math.min(f.queda, resta);
      if (toma <= MEDIO_PESO) continue;
      f.queda -= toma;
      resta -= toma;
      fila.partes.push({ f, monto: toma });
    }
    if (resta > MEDIO_PESO) error = error || 'La plata no alcanza para cubrir lo que ya pagaste: revisa cuánto tienes.';
  }
  return error;
}

function pintarArranque() {
  const error = repartirArranque();
  const caja = $('#arranque-pagado-caja');
  caja.classList.toggle('oculto', !arranque.filas.length);
  $('#arranque-pagado').innerHTML = arranque.filas.map((fila, i) => {
    const sugerido = fila.partes.length
      ? fila.partes.map((p) => (fila.partes.length > 1 ? `${p.f.nombre} ${fmt(p.monto)}` : p.f.nombre)).join(' + ')
      : 'no alcanza';
    return `<div class="arranque-fila">
      <span class="arranque-que"><b>${fmt(fila.monto)}</b> ${esc(fila.texto)}</span>
      <select data-i="${i}" aria-label="De dónde salió ${esc(fila.texto)}">
        <option value="auto">${fila.eleccion === 'auto' ? `Sugerido: ${esc(sugerido)}` : 'Como sugiera la app'}</option>
        ${arranque.fondos.filter((f) => f.monto > MEDIO_PESO).map((f) =>
          `<option value="${f.clave}" ${fila.eleccion === f.clave ? 'selected' : ''}>${esc(f.nombre)}</option>`).join('')}
      </select>
    </div>`;
  }).join('');
  $('#arranque-error').textContent = error;
  $('#arranque-error').classList.toggle('error', !!error);
  arranque.listo = !error;
  $('#arranque-ok').disabled = !!error;
}

async function abrirArranque() {
  const datos = await api('/api/bolsillos/arranque');
  arranque = { datos, filas: [], fondos: [], listo: false };
  formArranque.reset();
  const enFranjas = datos.franjas.reduce((s, f) => s + f.monto, 0);
  $('#arranque-franjas').textContent = datos.con_mensajeria && datos.franjas.length
    ? `Viene con lo que tienes anotado en «¿Dónde tengo la plata?» (${enumerar(datos.franjas.map((f) => `${f.nombre} ${fmt(f.monto)}`))}). ` +
      'Cuéntala de nuevo y corrige si no coincide.'
    : 'Efectivo, cuentas y billeteras: todo lo que tienes disponible para gastar.';
  if (datos.con_mensajeria && datos.franjas.length) ponerDinero(formArranque.en_mano, enFranjas);
  calcularArranque();
  dlgArranque.showModal();
}

formArranque.en_mano.addEventListener('input', calcularArranque);
$('#arranque-pagado').addEventListener('change', (e) => {
  if (e.target.tagName !== 'SELECT') return;
  const i = +e.target.dataset.i;
  arranque.filas[i].eleccion = e.target.value;
  pintarArranque();
  const lista = $(`#arranque-pagado select[data-i="${i}"]`);
  if (lista) lista.focus();
});

formArranque.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.submitter?.value !== 'guardar') { dlgArranque.close(); return; }
  if (!arranque || !arranque.listo) return;
  $('#arranque-ok').disabled = true; // evita el doble clic mientras responde
  const asignacion = arranque.filas.map((fila) => ({
    movimiento_id: fila.movimiento_id, item_id: fila.item_id,
    pagos: fila.partes.map((p) => (p.f.origen === 'inicial'
      ? { origen: 'inicial', monto: p.monto }
      : { origen: p.f.origen, origen_id: p.f.origen_id, monto: p.monto })),
  }));
  let r;
  try {
    r = await api('/api/bolsillos/activar', post({ en_mano: arranque.enMano, asignacion }));
  } catch {
    // api() ya avisó. Los datos pudieron cambiar: se vuelve a pedir el punto de partida
    try { arranque.datos = await api('/api/bolsillos/arranque'); calcularArranque(); } catch { dlgArranque.close(); }
    return;
  }
  dlgArranque.close();
  MODULOS_ACTIVOS.add(MODULO_BOLSILLOS);
  aplicarModulos();
  await cargarBolsillos();
  toast(r.saldo_inicial > MEDIO_PESO
    ? `«Plata por bolsillos» quedó activa. Arrancas con ${fmt(r.saldo_inicial)} de saldo inicial.`
    : '«Plata por bolsillos» quedó activa.');
  refrescarTrasBolsillos();
});

function refrescarTrasBolsillos() {
  cargarResumen();
  cargarMovimientos();
  if ($('#vista-mensajeria').classList.contains('activa')) cargarMensajeria();
}

// Lo llama sesion.js cuando en ➕ se toca el botón de esta funcionalidad
async function alternarBolsillos(estaActiva) {
  if (!estaActiva) {
    dlgModulos.close();
    await abrirArranque();
    return;
  }
  if (!(await confirmar('¿Desactivar «Plata por bolsillos»? Se borra el registro de dónde salió cada pago y de cuándo ' +
    'recibiste cada ingreso. Tus movimientos no se tocan. Si la vuelves a activar, hay que hacer de nuevo el punto de partida.',
  { ok: 'Desactivar', peligro: true, retardo: 800 }))) return;
  await api('/api/modulos/' + MODULO_BOLSILLOS, post({ activar: false }));
  MODULOS_ACTIVOS.delete(MODULO_BOLSILLOS);
  aplicarModulos();
  await cargarBolsillos();
  abrirModulos();
  refrescarTrasBolsillos();
}
