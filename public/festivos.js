// Festivos de Colombia (Ley 51 de 1983 "Ley Emiliani"): fechas fijas, fechas
// ligadas a la Pascua, y fechas que se trasladan al lunes siguiente.
// Se calculan localmente (sin API) — verificado contra Nager.Date 2022–2027.
(function (raiz) {
  'use strict';

  // Domingo de Pascua (algoritmo de Butcher, calendario gregoriano)
  function pascua(anio) {
    const a = anio % 19;
    const b = Math.floor(anio / 100);
    const c = anio % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const mes = Math.floor((h + l - 7 * m + 114) / 31);
    const dia = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(anio, mes - 1, dia);
  }

  function mas(fecha, dias) {
    const f = new Date(fecha);
    f.setDate(f.getDate() + dias);
    return f;
  }

  // Traslado Emiliani: si no cae lunes, pasa al lunes siguiente
  function alLunes(fecha) {
    return mas(fecha, (8 - fecha.getDay()) % 7);
  }

  function clave(fecha) {
    return `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}-` +
           `${String(fecha.getDate()).padStart(2, '0')}`;
  }

  function calcular(anio) {
    const p = pascua(anio);
    const fijos = [
      [0, 1, 'Año Nuevo'], [4, 1, 'Día del Trabajo'], [6, 20, 'Día de la Independencia'],
      [7, 7, 'Batalla de Boyacá'], [11, 8, 'Inmaculada Concepción'], [11, 25, 'Navidad'],
    ];
    const emilianiFijos = [
      [0, 6, 'Reyes Magos'], [2, 19, 'San José'], [5, 29, 'San Pedro y San Pablo'],
      [7, 15, 'Asunción de la Virgen'], [9, 12, 'Día de la Raza'],
      [10, 1, 'Todos los Santos'], [10, 11, 'Independencia de Cartagena'],
    ];
    if (anio >= 2026) {
      // Ley 2382 de 2024: 9 de julio, con traslado al lunes (rige desde 2026)
      emilianiFijos.push([6, 9, 'Virgen de Chiquinquirá']);
    }
    const festivos = new Map();
    // Si dos festivos caen el mismo día (p. ej. 30/06/2025), se unen los nombres
    const poner = (fecha, nombre) => {
      const k = clave(fecha);
      festivos.set(k, festivos.has(k) ? `${festivos.get(k)} y ${nombre}` : nombre);
    };
    for (const [mes, dia, nombre] of fijos) poner(new Date(anio, mes, dia), nombre);
    poner(mas(p, -3), 'Jueves Santo');
    poner(mas(p, -2), 'Viernes Santo');
    for (const [mes, dia, nombre] of emilianiFijos) poner(alLunes(new Date(anio, mes, dia)), nombre);
    poner(alLunes(mas(p, 39)), 'Ascensión del Señor');
    poner(alLunes(mas(p, 60)), 'Corpus Christi');
    poner(alLunes(mas(p, 68)), 'Sagrado Corazón');
    return festivos;
  }

  const cache = {};
  // Devuelve Map 'YYYY-MM-DD' → nombre del festivo, para el año pedido
  raiz.festivosDe = function (anio) {
    return (cache[anio] = cache[anio] || calcular(anio));
  };
})(typeof window !== 'undefined' ? window : globalThis);
