'use strict';
/* global CARGADORES, $, MESES, MODULOS_ACTIVOS, api, fmt, fmtEje, filaTip,
   mostrarTooltip, ocultarTooltip */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ============================================================= RESUMEN
async function cargarResumen() {
  const anio = parseInt($('#res-anio').value, 10);
  const d = await api('/api/resumen?anio=' + anio);
  const meses = Array.from({ length: 12 }, (_, i) =>
    d.meses.find((m) => m.mes === i + 1) || { mes: i + 1, ingresos: 0, gastos: 0, gastos_pdt: 0 });
  const totIng = meses.reduce((s, m) => s + m.ingresos, 0);
  const totGas = meses.reduce((s, m) => s + m.gastos, 0);
  const balance = totIng - totGas;
  const mens = d.mensajeria;
  const mensNeto = mens.reduce((s, m) => s + m.ingreso - m.moto - m.otros, 0);

  $('#res-tarjetas').innerHTML = `
    <div class="tarjeta"><div class="etiqueta">Ingresos ${anio}</div>
      <div class="valor">${fmt(totIng)}</div></div>
    <div class="tarjeta"><div class="etiqueta">Gastos ${anio}</div>
      <div class="valor">${fmt(totGas)}</div>
      <div class="detalle">Pendientes: ${fmt(meses.reduce((s, m) => s + m.gastos_pdt, 0))}</div></div>
    <div class="tarjeta"><div class="etiqueta">Balance ${anio}</div>
      <div class="valor ${balance >= 0 ? 'positivo' : 'negativo'}">${balance >= 0 ? '▲' : '▼'} ${fmt(balance)}</div>
      <div class="detalle">${balance >= 0 ? 'A favor' : 'En contra'}</div></div>
    <div class="tarjeta"><div class="etiqueta">Deudas ${anio}</div>
      <div class="valor">${fmt(d.deudas.saldo)}</div>
      <div class="detalle">${d.deudas.pendientes || 0} de ${d.deudas.total || 0} pendientes · total ${fmt(d.deudas.monto)}</div></div>
    ${MODULOS_ACTIVOS.has('mensajeria') ? `
    <div class="tarjeta"><div class="etiqueta">Mensajería ${anio} (neto)</div>
      <div class="valor ${mensNeto >= 0 ? 'positivo' : 'negativo'}">${fmt(mensNeto)}</div>
      <div class="detalle">Ya incluido en los ingresos</div></div>` : ''}`;

  $('#bar-sub').textContent = `Año ${anio}`;
  dibujarBarras($('#grafica-barras'), meses);
  dibujarSerie($('#grafica-serie'), d.serie);

  const tabla = $('#tabla-mens-meses');
  tabla.querySelector('tbody').innerHTML = mens.length
    ? mens.map((m) => {
        const neto = m.ingreso - m.moto - m.otros;
        return `<tr><td>${MESES[m.mes - 1]}</td><td class="num">${fmt(m.ingreso)}</td>
          <td class="num">${fmt(m.moto)}</td><td class="num">${fmt(m.otros)}</td>
          <td class="num ${neto >= 0 ? 'positivo' : 'negativo'}">${fmt(neto)}</td></tr>`;
      }).join('')
    : '<tr><td colspan="5" class="vacio">Sin registros de mensajería este año</td></tr>';
  let pie = tabla.querySelector('tfoot');
  if (!pie) pie = tabla.createTFoot();
  const ti = mens.reduce((s, m) => s + m.ingreso, 0);
  const tg = mens.reduce((s, m) => s + m.moto, 0);
  const to = mens.reduce((s, m) => s + m.otros, 0);
  pie.innerHTML = mens.length ? `<tr><td>Total</td><td class="num">${fmt(ti)}</td>
    <td class="num">${fmt(tg)}</td><td class="num">${fmt(to)}</td>
    <td class="num">${fmt(ti - tg - to)}</td></tr>` : '';
  $('#mens-resumen-sub').textContent = mens.length
    ? `Ingresos ${fmt(ti)} · gastos vehículo ${fmt(tg)} · otros ${fmt(to)} — el neto de cada mes ya cuenta como ingreso en Movimientos` : '';
}

// escala "bonita" hacia arriba (1/2/5 × 10^n)
function techoBonito(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function el(tag, atributos, texto) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(atributos)) e.setAttribute(k, v);
  if (texto != null) e.textContent = texto;
  return e;
}
// barra con extremo de dato redondeado (4px) y base recta
function rutaBarra(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  if (h <= 0) return '';
  return `M${x},${y + h} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + w - r},${y} ` +
         `Q${x + w},${y} ${x + w},${y + r} L${x + w},${y + h} Z`;
}
function rejilla(svg, mx, my, ancho, alto, max, ticks) {
  for (let i = 0; i <= ticks; i++) {
    const y = my + alto - (alto * i) / ticks;
    svg.appendChild(el('line', {
      x1: mx, x2: mx + ancho, y1: y, y2: y,
      stroke: i === 0 ? 'var(--baseline)' : 'var(--grid)', 'stroke-width': 1,
    }));
    svg.appendChild(el('text', {
      x: mx - 6, y: y + 3.5, 'text-anchor': 'end',
      fill: 'var(--muted)', 'font-size': 10.5,
    }, fmtEje((max * i) / ticks)));
  }
}

function dibujarBarras(svg, meses) {
  svg.innerHTML = '';
  const W = 720, H = 260, mx = 50, my = 14, mb = 26;
  const ancho = W - mx - 10, alto = H - my - mb;
  const max = techoBonito(Math.max(1, ...meses.map((m) => Math.max(m.ingresos, m.gastos))));
  rejilla(svg, mx, my, ancho, alto, max, 4);
  const grupo = ancho / 12;
  const barW = Math.min(17, grupo / 2 - 4);
  meses.forEach((m, i) => {
    const cx = mx + grupo * i + grupo / 2;
    // separación de 2px entre las dos barras del grupo
    for (const [serie, valor, dx] of [['1', m.ingresos, -barW - 1], ['2', m.gastos, 1]]) {
      const h = (valor / max) * alto;
      if (h > 0) svg.appendChild(el('path', {
        d: rutaBarra(cx + dx, my + alto - h, barW, h, 4),
        fill: `var(--serie-${serie})`,
      }));
    }
    svg.appendChild(el('text', {
      x: cx, y: H - 8, 'text-anchor': 'middle', fill: 'var(--muted)', 'font-size': 10.5,
    }, MESES[i].slice(0, 3)));
    const zona = el('rect', {
      x: mx + grupo * i, y: my, width: grupo, height: alto, fill: 'transparent',
    });
    zona.addEventListener('mousemove', (e) => mostrarTooltip(
      `<div class="t-titulo">${MESES[i]}</div>` +
      filaTip('Ingresos', m.ingresos) + filaTip('Gastos', m.gastos) +
      filaTip('Balance', m.ingresos - m.gastos), e.clientX, e.clientY));
    zona.addEventListener('mouseleave', ocultarTooltip);
    svg.appendChild(zona);
  });
}

function dibujarSerie(svg, serie) {
  svg.innerHTML = '';
  if (!serie.length) return;
  const W = 720, H = 240, mx = 50, my = 14, mb = 24, mr = 76;
  const ancho = W - mx - mr, alto = H - my - mb;
  const max = techoBonito(Math.max(1, ...serie.map((p) => Math.max(p.ingresos, p.gastos))));
  rejilla(svg, mx, my, ancho, alto, max, 4);
  const px = (i) => mx + (serie.length === 1 ? ancho / 2 : (ancho * i) / (serie.length - 1));
  const py = (v) => my + alto - (v / max) * alto;
  // etiquetas de años en los eneros (o el primer punto)
  serie.forEach((p, i) => {
    if (p.mes === 1 || i === 0) {
      svg.appendChild(el('line', {
        x1: px(i), x2: px(i), y1: my, y2: my + alto, stroke: 'var(--grid)', 'stroke-width': 1,
      }));
      svg.appendChild(el('text', {
        x: px(i) + 3, y: H - 8, fill: 'var(--muted)', 'font-size': 10.5,
      }, String(p.anio)));
    }
  });
  for (const [serieN, campo] of [['1', 'ingresos'], ['2', 'gastos']]) {
    svg.appendChild(el('path', {
      d: serie.map((p, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)},${py(p[campo]).toFixed(1)}`).join(' '),
      fill: 'none', stroke: `var(--serie-${serieN})`, 'stroke-width': 2,
      'stroke-linejoin': 'round', 'stroke-linecap': 'round',
    }));
  }
  // etiquetas directas al final de cada línea (texto en tinta, punto en color);
  // si los extremos quedan muy cerca, se separan verticalmente para no chocar
  const fin = serie[serie.length - 1];
  const etiquetas = [
    ['1', 'ingresos', 'Ingresos', py(fin.ingresos)],
    ['2', 'gastos', 'Gastos', py(fin.gastos)],
  ].sort((a, b) => a[3] - b[3]);
  if (etiquetas[1][3] - etiquetas[0][3] < 14) {
    const centro = (etiquetas[0][3] + etiquetas[1][3]) / 2;
    etiquetas[0][3] = centro - 7;
    etiquetas[1][3] = centro + 7;
  }
  for (const [serieN, campo, nombre, yEtiqueta] of etiquetas) {
    svg.appendChild(el('circle', {
      cx: px(serie.length - 1), cy: py(fin[campo]), r: 3.5,
      fill: `var(--serie-${serieN})`, stroke: 'var(--surface)', 'stroke-width': 2,
    }));
    svg.appendChild(el('text', {
      x: px(serie.length - 1) + 8, y: yEtiqueta + 3.5,
      fill: 'var(--ink-2)', 'font-size': 11,
    }, nombre));
  }
  // capa de hover: línea guía + marcadores + tooltip
  const guia = el('line', { y1: my, y2: my + alto, stroke: 'var(--baseline)', 'stroke-width': 1, opacity: 0 });
  const m1 = el('circle', { r: 4.5, fill: 'var(--serie-1)', stroke: 'var(--surface)', 'stroke-width': 2, opacity: 0 });
  const m2 = el('circle', { r: 4.5, fill: 'var(--serie-2)', stroke: 'var(--surface)', 'stroke-width': 2, opacity: 0 });
  svg.append(guia, m1, m2);
  const zona = el('rect', { x: mx, y: my, width: ancho, height: alto, fill: 'transparent' });
  zona.addEventListener('mousemove', (e) => {
    const caja = svg.getBoundingClientRect();
    const xSVG = ((e.clientX - caja.left) / caja.width) * W;
    const i = Math.max(0, Math.min(serie.length - 1,
      Math.round(((xSVG - mx) / ancho) * (serie.length - 1))));
    const p = serie[i];
    guia.setAttribute('x1', px(i)); guia.setAttribute('x2', px(i)); guia.setAttribute('opacity', 1);
    m1.setAttribute('cx', px(i)); m1.setAttribute('cy', py(p.ingresos)); m1.setAttribute('opacity', 1);
    m2.setAttribute('cx', px(i)); m2.setAttribute('cy', py(p.gastos)); m2.setAttribute('opacity', 1);
    mostrarTooltip(`<div class="t-titulo">${MESES[p.mes - 1]} ${p.anio}</div>` +
      filaTip('Ingresos', p.ingresos) + filaTip('Gastos', p.gastos) +
      filaTip('Balance', p.ingresos - p.gastos), e.clientX, e.clientY);
  });
  zona.addEventListener('mouseleave', () => {
    guia.setAttribute('opacity', 0); m1.setAttribute('opacity', 0); m2.setAttribute('opacity', 0);
    ocultarTooltip();
  });
  svg.appendChild(zona);
}

$('#res-anio').addEventListener('change', cargarResumen);

// Cada módulo se apunta solo en el registro de core.js: así el despachador de
// pestañas no tiene que conocerlos de antemano.
CARGADORES.resumen = cargarResumen;
