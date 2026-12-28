// «Plata por bolsillos»: llevar la cuenta de dónde sale la plata de cada gasto.
//
// Funcionalidad opcional (se activa por cuenta desde ➕, con un punto de
// partida). Se pidió ESTRICTA: «la contabilidad siempre alineada, lo
// que entra contra lo que sale». De ahí salen las dos reglas que este archivo
// hace cumplir en cada escritura:
//
//   1. Ningún gasto pasa a OK sin decir de qué bolsillo salió la plata: sus
//      pagos tienen que cubrir exactamente lo que le faltaba por pagar.
//   2. A ningún bolsillo se le carga más de lo que tiene.
//
// QUÉ ES UN BOLSILLO
//   - un ingreso ya recibido: un movimiento de tipo ingreso, en OK y con
//     `recibido_el` (los ingresos en OK de antes de activar no la tienen y
//     quedan como histórico);
//   - el neto de mensajería de un mes, desde el mes de arranque
//     (ajustes.bolsillos_desde). Es el único que puede quedar en negativo, y
//     solo por sus propios registros diarios (tanquear antes de producir): eso
//     no se impide, pero con un bolsillo en rojo no se puede pagar nada.
//
// La plata no se vence: lo que sobra en un bolsillo sigue ahí el mes siguiente.
//
// QUÉ ES UN PAGO (tabla `pagos`)
//   - directo: el que se hace al marcar el gasto como OK (item_id NULL). Un
//     gasto en PDT no tiene pagos directos; uno en OK cumple
//     monto = abonos + pagos directos.
//   - de un abono: cada gasto parcial (movimiento_items) sale de un bolsillo.
//
// CÓMO SE GARANTIZA
// Cada operación valida primero en JS, para poder explicar bien por qué no se
// puede. Pero entre esa lectura y la escritura otra petición puede cambiar las
// cosas, así que la escritura va en un lote (una transacción de D1) que termina
// con sentencias «afirmar»: no hacen nada si las reglas siguen en pie y violan
// a propósito un CHECK si no, con lo que D1 deshace el lote entero. Las
// afirmaciones miran solo lo que la operación tocó: si miraran toda la cuenta,
// un dato viejo descuadrado dejaría la cuenta sin poder escribir nada.

export const MODULO_BOLSILLOS = 'bolsillos';

const TOL = 0.5; // los montos son pesos enteros, pero la columna es REAL
const MAX_BOLSILLOS_POR_PAGO = 12;
const ORIGENES = ['ingreso', 'mensajeria'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const CONCEPTO_SALDO = 'Saldo inicial';
const CONCEPTO_AJUSTE = 'Ajuste inicial: gastos sin registrar';
const HUBO_CAMBIOS = 'Los datos cambiaron mientras tanto y ya no se puede. Actualiza y vuelve a intentarlo.';

const pesos = (v) => {
  const x = Math.round(Number(v) || 0);
  return `${x < 0 ? '-' : ''}$ ${String(Math.abs(x)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
};
const claveDe = (p) => `${p.origen}:${p.origen_id}`;
const cuantos = (k, uno, varios) => `${k} ${k === 1 ? uno : varios}`;

// ============================================================ fragmentos SQL
// En TODAS las sentencias de este archivo ?1 es el usuario.
const SQL_DESDE = "(SELECT CAST(valor AS INTEGER) FROM ajustes WHERE usuario_id = ?1 AND clave = 'bolsillos_desde')";
const SQL_ABONADO = (m) => `COALESCE((SELECT SUM(i.monto) FROM movimiento_items i WHERE i.movimiento_id = ${m}.id), 0)`;
const SQL_DIRECTO = (m) =>
  `COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.movimiento_id = ${m}.id AND p.item_id IS NULL), 0)`;
const SQL_USADO = (origen, origenId) =>
  `COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.usuario_id = ?1 AND p.origen = ${origen} AND p.origen_id = ${origenId}), 0)`;

// Los bolsillos de la cuenta, con lo recibido y lo usado de cada uno.
// Mensajería sale de sus registros Y de los pagos: si alguien borra todos los
// registros de un mes con el que ya pagó algo, el bolsillo sigue existiendo
// (en rojo) en vez de desaparecer llevándose la cuenta.
const SQL_BOLSILLOS = `
  SELECT 'ingreso' AS origen, m.id AS origen_id, m.anio AS anio, m.mes AS mes, m.concepto AS nombre,
         m.recibido_el AS recibido_el, m.monto AS recibido, ${SQL_USADO("'ingreso'", 'm.id')} AS usado
  FROM movimientos m
  WHERE m.usuario_id = ?1 AND m.tipo = 'ingreso' AND m.estado = 'OK' AND m.recibido_el IS NOT NULL
  UNION ALL
  SELECT 'mensajeria', per.periodo, per.periodo / 100, per.periodo % 100, 'Mensajería', NULL,
         COALESCE((SELECT SUM(CASE WHEN i.tipo = 'ingreso' THEN i.monto ELSE -i.monto END)
                   FROM mensajeria_items i
                   WHERE i.usuario_id = ?1 AND CAST(strftime('%Y%m', i.fecha) AS INTEGER) = per.periodo), 0),
         ${SQL_USADO("'mensajeria'", 'per.periodo')}
  FROM (SELECT CAST(strftime('%Y%m', fecha) AS INTEGER) AS periodo FROM mensajeria_items WHERE usuario_id = ?1
        UNION
        SELECT origen_id FROM pagos WHERE usuario_id = ?1 AND origen = 'mensajeria') per
  WHERE per.periodo >= ${SQL_DESDE}
    AND EXISTS (SELECT 1 FROM usuario_modulos WHERE usuario_id = ?1 AND modulo = 'mensajeria')`;

// ---- lo que NO puede quedar así después de escribir (ver afirmar()) ----
// A algún bolsillo de la lista (?2: [{origen, origen_id}]) se le cargó más de
// lo que tiene. Vale también para algo que ya no es bolsillo: ahí tiene 0.
const HAY_SOBREGIRO = `EXISTS (
  SELECT 1 FROM json_each(?2) j WHERE
    ${SQL_USADO("json_extract(j.value, '$.origen')", "json_extract(j.value, '$.origen_id')")}
    > MAX(COALESCE((SELECT b.recibido FROM (${SQL_BOLSILLOS}) b
                    WHERE b.origen = json_extract(j.value, '$.origen')
                      AND b.origen_id = json_extract(j.value, '$.origen_id')), 0), 0) + ${TOL})`;

// Un gasto entra en la cuenta estricta si es del mes de arranque en adelante o
// si ya tiene algún pago; los pagados antes de activar son histórico.
const SQL_ES_ESTRICTO = (m) =>
  `(${m}.anio * 100 + ${m}.mes >= ${SQL_DESDE} OR EXISTS (SELECT 1 FROM pagos p WHERE p.movimiento_id = ${m}.id))`;
const SQL_GASTO_MAL = (m) => `(
    (${m}.estado <> 'OK' AND EXISTS (SELECT 1 FROM pagos p WHERE p.movimiento_id = ${m}.id AND p.item_id IS NULL))
    OR (${m}.estado = 'OK' AND ${SQL_ES_ESTRICTO(m)}
        AND ABS(${m}.monto - ${SQL_ABONADO(m)} - ${SQL_DIRECTO(m)}) >= ${TOL}))`;
// Algún gasto de la lista (?2: ids) quedó descuadrado, o quedaron pagos
// colgando de algo que ya no es un gasto de esta cuenta.
const HAY_GASTO_DESCUADRADO = `(
  EXISTS (SELECT 1 FROM movimientos m WHERE m.usuario_id = ?1 AND m.tipo = 'gasto'
          AND m.id IN (SELECT value FROM json_each(?2)) AND ${SQL_GASTO_MAL('m')})
  OR EXISTS (SELECT 1 FROM pagos p WHERE p.usuario_id = ?1 AND p.movimiento_id IN (SELECT value FROM json_each(?2))
          AND NOT EXISTS (SELECT 1 FROM movimientos m WHERE m.id = p.movimiento_id AND m.usuario_id = ?1 AND m.tipo = 'gasto')))`;
// Algún abono de la lista (?2: ids) no quedó cubierto exactamente por sus
// pagos, o quedaron pagos de un abono que ya no existe.
const SQL_PAGADO_DEL_ABONO = (i) => `COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.item_id = ${i}.id), 0)`;
const HAY_ABONO_DESCUADRADO = `(
  EXISTS (SELECT 1 FROM movimiento_items i WHERE i.usuario_id = ?1 AND i.id IN (SELECT value FROM json_each(?2))
          AND ABS(i.monto - ${SQL_PAGADO_DEL_ABONO('i')}) >= ${TOL})
  OR EXISTS (SELECT 1 FROM pagos p WHERE p.usuario_id = ?1 AND p.item_id IN (SELECT value FROM json_each(?2))
          AND NOT EXISTS (SELECT 1 FROM movimiento_items i
                          WHERE i.id = p.item_id AND i.movimiento_id = p.movimiento_id AND i.usuario_id = ?1)))`;

// ---- las mismas reglas sobre TODA la cuenta: solo para activar (se arranca
// alineado o no se arranca) y para la revisión que usan las pruebas ----
const SQL_PAGO_SIN_BOLSILLO = (p) => `NOT EXISTS (
    SELECT 1 FROM (${SQL_BOLSILLOS}) b WHERE b.origen = ${p}.origen AND b.origen_id = ${p}.origen_id)`;
const SQL_ABONO_ESTRICTO_MAL = `
    i.usuario_id = ?1 AND ABS(i.monto - ${SQL_PAGADO_DEL_ABONO('i')}) >= ${TOL}
    AND (EXISTS (SELECT 1 FROM pagos p WHERE p.item_id = i.id)
         OR EXISTS (SELECT 1 FROM movimientos m WHERE m.id = i.movimiento_id AND m.anio * 100 + m.mes >= ${SQL_DESDE}))`;
const HAY_ALGO_MAL_EN_LA_CUENTA = `(
  EXISTS (SELECT 1 FROM (${SQL_BOLSILLOS}) b WHERE b.usado > MAX(b.recibido, 0) + ${TOL} AND b.usado > ${TOL})
  OR EXISTS (SELECT 1 FROM pagos p WHERE p.usuario_id = ?1 AND ${SQL_PAGO_SIN_BOLSILLO('p')})
  OR EXISTS (SELECT 1 FROM movimientos m WHERE m.usuario_id = ?1 AND m.tipo = 'gasto' AND ${SQL_GASTO_MAL('m')})
  OR EXISTS (SELECT 1 FROM movimiento_items i WHERE ${SQL_ABONO_ESTRICTO_MAL}))`;

const SQL_INSERTAR_PAGOS = `
  INSERT INTO pagos (usuario_id, movimiento_id, item_id, origen, origen_id, monto, fecha)
  SELECT ?1, json_extract(value, '$.movimiento_id'), json_extract(value, '$.item_id'), json_extract(value, '$.origen'),
         json_extract(value, '$.origen_id'), json_extract(value, '$.monto'), json_extract(value, '$.fecha')
  FROM json_each(?2)`;

// Columnas que se le suman a cada fila de GET /api/movimientos y de los abonos
// cuando la cuenta tiene la funcionalidad activa. Las usa src/index.js.
export const SQL_PAGOS_DEL_MOVIMIENTO = `
  (SELECT json_group_array(json(x.fila)) FROM (
     SELECT json_object('origen', p.origen, 'origen_id', p.origen_id, 'monto', p.monto, 'fecha', p.fecha) AS fila
     FROM pagos p WHERE p.movimiento_id = m.id AND p.item_id IS NULL ORDER BY p.id) x) AS pagos`;
export const SQL_ORIGEN_DEL_ABONO = `
  (SELECT p.origen FROM pagos p WHERE p.item_id = i.id ORDER BY p.id LIMIT 1) AS origen,
  (SELECT p.origen_id FROM pagos p WHERE p.item_id = i.id ORDER BY p.id LIMIT 1) AS origen_id`;

// ============================================================ utilidades
// Sentencia para el final de un lote: no hace nada si `hayProblema` es falso y,
// si es cierto, intenta guardar un pago de monto 0, que el CHECK (monto > 0)
// rechaza. Ese error deshace el lote entero.
const afirmar = (db, hayProblema, uid, lista) => db.prepare(
  `INSERT INTO pagos (usuario_id, movimiento_id, origen, origen_id, monto, fecha)
   SELECT 0, 0, 'ingreso', 0, 0, '' WHERE ${hayProblema}`).bind(uid, JSON.stringify(lista));
const afirmarCuenta = (db, uid) => db.prepare(
  `INSERT INTO pagos (usuario_id, movimiento_id, origen, origen_id, monto, fecha)
   SELECT 0, 0, 'ingreso', 0, 0, '' WHERE ${HAY_ALGO_MAL_EN_LA_CUENTA}`).bind(uid);

const esFallaDeAfirmacion = (e) => /CHECK constraint failed/i.test(String((e && e.message) || e));

// Un bolsillo por su nombre, para los mensajes: "Mensajería de diciembre",
// "Nómina (noviembre)".
function nombreDe(b) {
  if (!b) return 'ese bolsillo';
  const mes = MESES[b.mes - 1] || '';
  return b.origen === 'mensajeria' ? `Mensajería de ${mes}` : `"${b.nombre}" (${mes})`;
}

// Los pagos que manda el navegador: [{ origen, origen_id, monto }], sin repetir
// bolsillo. Devuelve { pagos } o { error }.
function leerPagos(valor) {
  if (!Array.isArray(valor) || !valor.length) return { error: 'Falta decir de qué bolsillo salió la plata' };
  if (valor.length > MAX_BOLSILLOS_POR_PAGO) return { error: 'Son demasiados bolsillos para un solo pago' };
  const vistos = new Set();
  const pagos = [];
  for (const p of valor) {
    const bien = p && typeof p === 'object' && ORIGENES.includes(p.origen) &&
      Number.isInteger(p.origen_id) && p.origen_id > 0 &&
      typeof p.monto === 'number' && isFinite(p.monto) && p.monto > 0;
    if (!bien) return { error: 'Hay un pago que no se reconoce' };
    if (vistos.has(claveDe(p))) return { error: 'El mismo bolsillo viene dos veces en el pago' };
    vistos.add(claveDe(p));
    pagos.push({ origen: p.origen, origen_id: p.origen_id, monto: p.monto });
  }
  return { pagos };
}

// Un solo bolsillo: { origen, origen_id }. Devuelve { bolsillo } o { error }.
function leerBolsillo(valor) {
  const bien = valor && typeof valor === 'object' && ORIGENES.includes(valor.origen) &&
    Number.isInteger(valor.origen_id) && valor.origen_id > 0;
  if (!bien) return { error: 'Falta decir de qué bolsillo salió la plata' };
  return { bolsillo: { origen: valor.origen, origen_id: valor.origen_id } };
}

// La fecha de un pago: hoy si no viene, nunca futura. Devuelve { fecha } o { error }.
function leerFecha(valor, hoy) {
  if (valor === undefined || valor === null || valor === '') return { fecha: hoy };
  const real = typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor) &&
    !isNaN(Date.parse(valor + 'T00:00:00Z')) &&
    new Date(valor + 'T00:00:00Z').toISOString().slice(0, 10) === valor;
  if (!real) return { error: 'Fecha inválida (AAAA-MM-DD)' };
  if (valor > hoy) return { error: 'La fecha de un pago no puede ser futura' };
  return { fecha: valor };
}

// `n` y `t` son los normalizadores de número y de texto de src/index.js, `hoy`
// da la fecha de hoy en Colombia y `tieneModulo` dice si la cuenta tiene una
// funcionalidad activa. Se reciben para no repetirlos ni importar en círculo.
export function crearBolsillos({ n, t, hoy, tieneModulo }) {
  const activos = (c) => tieneModulo(c, MODULO_BOLSILLOS);

  async function leerBolsillos(db, uid) {
    const { results } = await db.prepare(
      `SELECT * FROM (${SQL_BOLSILLOS}) ORDER BY anio DESC, mes DESC, origen DESC, origen_id`).bind(uid).all();
    return results.map((b) => ({ ...b, disponible: b.recibido - b.usado }));
  }

  // ¿Le alcanza a cada bolsillo para lo que se le pide? `aFavor` son montos que
  // la misma operación le devuelve antes de cobrarle (p. ej. al editar un abono
  // que ya salía de ese bolsillo). Devuelve el texto del problema, o null.
  function faltaDeFondos(bolsillos, pagos, aFavor = new Map()) {
    const mapa = new Map(bolsillos.map((b) => [claveDe(b), b]));
    for (const p of pagos) {
      const b = mapa.get(claveDe(p));
      if (!b) return 'Ese bolsillo no existe o todavía no tiene plata recibida';
      const disponible = b.disponible + (aFavor.get(claveDe(p)) || 0);
      if (disponible + TOL < p.monto) {
        return disponible > TOL
          ? `No alcanza: ${nombreDe(b)} tiene ${pesos(disponible)} disponibles y se le piden ${pesos(p.monto)}`
          : `No alcanza: ${nombreDe(b)} no tiene plata disponible`;
      }
    }
    return null;
  }

  // Ejecuta un lote que termina en afirmaciones. Devuelve { r } con los
  // resultados o { rechazo } con la respuesta 409 si alguna afirmación falló.
  async function escribir(c, sentencias, mensaje = HUBO_CAMBIOS) {
    try {
      return { r: await c.env.DB.batch(sentencias) };
    } catch (e) {
      if (esFallaDeAfirmacion(e)) return { rechazo: c.json({ error: mensaje }, 409) };
      throw e;
    }
  }

  const leerDesde = async (db, uid) => {
    const f = await db.prepare(`SELECT ${SQL_DESDE} AS desde`).bind(uid).first();
    return f && f.desde ? f.desde : null;
  };
  const usadoDeIngreso = async (db, uid, id) => (await db.prepare(
    `SELECT ${SQL_USADO("'ingreso'", '?2')} AS usado,
            (SELECT COUNT(*) FROM pagos p WHERE p.usuario_id = ?1 AND p.origen = 'ingreso' AND p.origen_id = ?2) AS pagos`)
    .bind(uid, id).first());
  const ingresoConPagos = (mov, u) =>
    `Con la plata de "${mov.concepto}" ya pagaste ${cuantos(u.pagos, 'gasto', 'gastos')} por ${pesos(u.usado)}`;

  // ========================================================== lectura
  async function verEstado(c) {
    const db = c.env.DB;
    const uid = c.get('userId');
    if (!(await activos(c))) return c.json({ activo: false, desde: null, bolsillos: [] });
    const [desde, bolsillos] = await Promise.all([leerDesde(db, uid), leerBolsillos(db, uid)]);
    return c.json({ activo: true, desde, bolsillos });
  }

  // Los pagos hechos con un bolsillo, del más reciente al más viejo
  async function verPagos(c) {
    const leido = leerBolsillo({ origen: c.req.query('origen'), origen_id: parseInt(c.req.query('origen_id'), 10) });
    if (leido.error) return c.json({ error: 'Bolsillo no reconocido' }, 400);
    const { results } = await c.env.DB.prepare(`
      SELECT p.id, p.fecha, p.monto, p.movimiento_id, p.item_id, m.concepto, m.anio, m.mes, i.concepto AS abono
      FROM pagos p JOIN movimientos m ON m.id = p.movimiento_id AND m.usuario_id = ?1
      LEFT JOIN movimiento_items i ON i.id = p.item_id
      WHERE p.usuario_id = ?1 AND p.origen = ?2 AND p.origen_id = ?3
      ORDER BY p.fecha DESC, p.id DESC`).bind(c.get('userId'), leido.bolsillo.origen, leido.bolsillo.origen_id).all();
    return c.json(results);
  }

  // Lo que no cumple las reglas, en toda la cuenta. No debería salir nunca
  // nada: es lo que miran las pruebas después de cada operación.
  async function verRevision(c) {
    const db = c.env.DB;
    const uid = c.get('userId');
    if (!(await activos(c))) return c.json({ activo: false, problemas: [], avisos: [] });
    const [bolsillos, sinBolsillo, gastos, abonos] = await Promise.all([
      leerBolsillos(db, uid),
      db.prepare(`SELECT p.id, p.origen, p.origen_id, p.monto FROM pagos p
                  WHERE p.usuario_id = ?1 AND ${SQL_PAGO_SIN_BOLSILLO('p')}`).bind(uid).all(),
      db.prepare(`SELECT m.id, m.concepto, m.estado, m.monto, ${SQL_ABONADO('m')} AS abonado, ${SQL_DIRECTO('m')} AS directo
                  FROM movimientos m WHERE m.usuario_id = ?1 AND m.tipo = 'gasto' AND ${SQL_GASTO_MAL('m')}`).bind(uid).all(),
      db.prepare(`SELECT i.id, i.movimiento_id, i.monto, ${SQL_PAGADO_DEL_ABONO('i')} AS pagado
                  FROM movimiento_items i WHERE ${SQL_ABONO_ESTRICTO_MAL}`).bind(uid).all(),
    ]);
    const problemas = [
      ...bolsillos.filter((b) => b.origen === 'ingreso' && b.usado > b.recibido + TOL)
        .map((b) => ({ tipo: 'bolsillo-sobregirado', ...b })),
      ...sinBolsillo.results.map((p) => ({ tipo: 'pago-sin-bolsillo', ...p })),
      ...gastos.results.map((g) => ({ tipo: 'gasto-descuadrado', ...g })),
      ...abonos.results.map((a) => ({ tipo: 'abono-descuadrado', ...a })),
    ];
    // Mensajería en rojo no rompe ninguna regla: es un aviso, no un problema
    const avisos = bolsillos.filter((b) => b.origen === 'mensajeria' && b.disponible < -TOL)
      .map((b) => ({ tipo: 'mensajeria-en-rojo', ...b }));
    return c.json({ activo: true, problemas, avisos });
  }

  // ========================================================== un movimiento
  // Marca OK un gasto en PDT. `pagos` cubre lo que le falta; con `cerrar`, el
  // gasto se queda en lo que suman sus abonos.
  async function pagarGasto(c, mov, { pagos: pedidos, fecha: fechaPedida, cerrar }) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const f = leerFecha(fechaPedida, hoy());
    if (f.error) return c.json({ error: f.error }, 400);
    const { abonado } = await db.prepare(
      'SELECT COALESCE(SUM(monto), 0) AS abonado FROM movimiento_items WHERE movimiento_id = ?1 AND usuario_id = ?2')
      .bind(mov.id, uid).first();
    const resto = mov.monto - abonado;
    const enPdt = "id = ?2 AND usuario_id = ?1 AND tipo = 'gasto' AND estado = 'PDT'";
    const alFinal = afirmar(db, HAY_GASTO_DESCUADRADO, uid, [mov.id]);

    if (cerrar) {
      if (abonado <= TOL) return c.json({ error: 'Cerrar en lo pagado solo vale para gastos que llevan abonos' }, 400);
      const { r, rechazo } = await escribir(c, [
        db.prepare(`UPDATE movimientos SET estado = 'OK', monto = ${SQL_ABONADO('movimientos')} WHERE ${enPdt}`)
          .bind(uid, mov.id),
        alFinal,
      ]);
      if (rechazo) return rechazo;
      if (!r[0].meta.changes) return c.json({ error: HUBO_CAMBIOS }, 409);
      return c.json({ ok: true, monto: abonado });
    }
    if (resto < -TOL) {
      return c.json({
        error: `Los abonos de "${mov.concepto}" suman ${pesos(abonado)}, más que su monto (${pesos(mov.monto)}). ` +
          'Para marcarlo OK hay que cerrarlo en lo pagado.',
        excedido: true,
      }, 409);
    }
    if (resto <= TOL) { // ya está pagado del todo con sus abonos (o es de $ 0)
      const { r, rechazo } = await escribir(c, [
        db.prepare(`UPDATE movimientos SET estado = 'OK' WHERE ${enPdt}`).bind(uid, mov.id),
        alFinal,
      ]);
      if (rechazo) return rechazo;
      if (!r[0].meta.changes) return c.json({ error: HUBO_CAMBIOS }, 409);
      return c.json({ ok: true });
    }

    const leido = leerPagos(pedidos);
    if (leido.error) return c.json({ error: leido.error }, 400);
    const suma = leido.pagos.reduce((s, p) => s + p.monto, 0);
    if (Math.abs(suma - resto) >= TOL) {
      return c.json({ error: `Los pagos suman ${pesos(suma)} y hay que cubrir ${pesos(resto)}` }, 400);
    }
    const falta = faltaDeFondos(await leerBolsillos(db, uid), leido.pagos);
    if (falta) return c.json({ error: falta }, 409);

    const filas = leido.pagos.map((p) => ({ ...p, movimiento_id: mov.id, item_id: null, fecha: f.fecha }));
    const { r, rechazo } = await escribir(c, [
      // solo si sigue siendo un gasto en PDT: si no, no entra ningún pago
      db.prepare(`${SQL_INSERTAR_PAGOS}
        WHERE EXISTS (SELECT 1 FROM movimientos WHERE id = ?3 AND usuario_id = ?1 AND tipo = 'gasto' AND estado = 'PDT')`)
        .bind(uid, JSON.stringify(filas), mov.id),
      db.prepare(`UPDATE movimientos SET estado = 'OK' WHERE ${enPdt}`).bind(uid, mov.id),
      afirmar(db, HAY_SOBREGIRO, uid, leido.pagos),
      alFinal,
    ]);
    if (rechazo) return rechazo;
    if (!r[1].meta.changes) return c.json({ error: HUBO_CAMBIOS }, 409);
    return c.json({ ok: true });
  }

  // PUT /api/movimientos/:id/estado con la funcionalidad activa
  async function cambiarEstado(c, id, b) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const mov = await db.prepare(
      'SELECT id, tipo, estado, monto, concepto FROM movimientos WHERE id = ?1 AND usuario_id = ?2').bind(id, uid).first();
    if (!mov) return c.json({ error: 'Movimiento no encontrado' }, 404);
    if (mov.estado === b.estado) return c.json({ ok: true });

    if (mov.tipo === 'gasto') {
      if (b.estado === 'OK') return pagarGasto(c, mov, b);
      // De OK a PDT: se borra de dónde salió y la plata vuelve a su bolsillo
      await db.batch([
        db.prepare('DELETE FROM pagos WHERE usuario_id = ?1 AND movimiento_id = ?2 AND item_id IS NULL').bind(uid, id),
        db.prepare("UPDATE movimientos SET estado = 'PDT' WHERE id = ?2 AND usuario_id = ?1 AND tipo = 'gasto'")
          .bind(uid, id),
      ]);
      return c.json({ ok: true });
    }

    if (b.estado === 'OK') { // el ingreso se recibió: desde ahora es un bolsillo
      const f = leerFecha(b.fecha, hoy());
      if (f.error) return c.json({ error: f.error }, 400);
      await db.prepare(
        "UPDATE movimientos SET estado = 'OK', recibido_el = ?3 WHERE id = ?2 AND usuario_id = ?1 AND tipo = 'ingreso'")
        .bind(uid, id, f.fecha).run();
      return c.json({ ok: true });
    }
    // Un ingreso con el que ya se pagó algo no puede volver a "sin recibir"
    const u = await usadoDeIngreso(db, uid, id);
    if (u.usado > TOL) {
      return c.json({
        error: `No se puede devolver a PDT: ${ingresoConPagos(mov, u).toLowerCase()}. ` +
          'Primero mueve esos pagos a otro bolsillo o devuelve esos gastos a PDT.',
        con_pagos: true,
      }, 409);
    }
    const { rechazo } = await escribir(c, [
      db.prepare(
        "UPDATE movimientos SET estado = 'PDT', recibido_el = NULL WHERE id = ?2 AND usuario_id = ?1 AND tipo = 'ingreso'")
        .bind(uid, id),
      afirmar(db, HAY_SOBREGIRO, uid, [{ origen: 'ingreso', origen_id: id }]),
    ]);
    return rechazo || c.json({ ok: true });
  }

  // POST /api/movimientos con la funcionalidad activa. `b` ya pasó validarMovimiento.
  async function crear(c, b) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const insertar = (estado, recibidoEl) => db.prepare(`
      INSERT INTO movimientos (usuario_id, anio, mes, tipo, monto, concepto, estado, nota, recibido_el)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`)
      .bind(uid, n(b.anio), n(b.mes), b.tipo, n(b.monto), t(b.concepto), estado, t(b.nota), recibidoEl).run();

    if (b.estado !== 'OK') return c.json({ id: (await insertar('PDT', null)).meta.last_row_id }, 201);
    const f = leerFecha(b.fecha, hoy());
    if (f.error) return c.json({ error: f.error }, 400);
    if (b.tipo === 'ingreso') return c.json({ id: (await insertar('OK', f.fecha)).meta.last_row_id }, 201);
    if (n(b.monto) <= TOL) return c.json({ id: (await insertar('OK', null)).meta.last_row_id }, 201);

    // Un gasto que nace pagado: antes de crear nada se revisa que el pago
    // valga, y luego se crea en PDT y se paga como cualquier otro. Si el pago
    // fallara en el último instante, lo creado se retira: no puede quedar un
    // gasto a medio hacer que nadie pidió.
    const leido = leerPagos(b.pagos);
    if (leido.error) return c.json({ error: leido.error }, 400);
    const suma = leido.pagos.reduce((s, p) => s + p.monto, 0);
    if (Math.abs(suma - n(b.monto)) >= TOL) {
      return c.json({ error: `Los pagos suman ${pesos(suma)} y el gasto es de ${pesos(n(b.monto))}` }, 400);
    }
    const falta = faltaDeFondos(await leerBolsillos(db, uid), leido.pagos);
    if (falta) return c.json({ error: falta }, 409);
    const id = (await insertar('PDT', null)).meta.last_row_id;
    const mov = { id, tipo: 'gasto', estado: 'PDT', monto: n(b.monto), concepto: t(b.concepto) };
    const respuesta = await pagarGasto(c, mov, { pagos: leido.pagos, fecha: f.fecha });
    if (respuesta.status !== 200) {
      await db.prepare('DELETE FROM movimientos WHERE id = ?2 AND usuario_id = ?1').bind(uid, id).run();
      return respuesta;
    }
    return c.json({ id }, 201);
  }

  // PUT /api/movimientos/:id con la funcionalidad activa. `b` ya pasó validarMovimiento.
  async function editar(c, id, b) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const act = await db.prepare(
      'SELECT id, anio, mes, tipo, estado, monto, concepto, recibido_el FROM movimientos WHERE id = ?1 AND usuario_id = ?2')
      .bind(id, uid).first();
    if (!act) return c.json({ error: 'Movimiento no encontrado' }, 404);
    if (b.estado !== act.estado) {
      return c.json({ error: 'El estado se cambia desde la tabla del mes, tocando OK o PDT en la fila' }, 400);
    }
    const [desde, deEste, usado] = await Promise.all([
      leerDesde(db, uid),
      db.prepare('SELECT id, item_id, origen, origen_id, monto FROM pagos WHERE usuario_id = ?1 AND movimiento_id = ?2 ORDER BY id')
        .bind(uid, id).all(),
      usadoDeIngreso(db, uid, id),
    ]);
    const pagosDeEste = deEste.results;
    const nuevo = n(b.monto);
    const esBolsillo = act.tipo === 'ingreso' && act.estado === 'OK' && !!act.recibido_el;

    if (b.tipo !== act.tipo && (act.estado === 'OK' || pagosDeEste.length || usado.usado > TOL)) {
      return c.json({
        error: act.estado === 'OK'
          ? 'Para cambiarle el tipo, devuélvelo primero a PDT'
          : 'No se le puede cambiar el tipo: tiene abonos pagados con tus bolsillos',
      }, 409);
    }
    if (esBolsillo && nuevo + TOL < usado.usado) {
      return c.json({ error: `${ingresoConPagos(act, usado)}: no puede quedar en menos` }, 409);
    }

    const sentencias = [];
    const cargados = []; // bolsillos a los que esta edición les cobra más
    if (act.tipo === 'gasto' && act.estado === 'OK') {
      const periodo = act.anio * 100 + act.mes;
      const periodoNuevo = n(b.anio) * 100 + n(b.mes);
      const estricto = (desde && periodo >= desde) || pagosDeEste.length > 0;
      if (!estricto && desde && periodoNuevo >= desde) {
        // pagado antes de activar: no puede aparecer como pagado en un mes que sí lleva la cuenta
        return c.json({ error: 'Para pasarlo a ese mes, devuélvelo primero a PDT' }, 409);
      }
      const delta = nuevo - act.monto;
      if (estricto && Math.abs(delta) >= TOL) {
        const directos = pagosDeEste.filter((p) => p.item_id === null);
        if (delta > 0) {
          // Subir el monto de algo ya pagado: la diferencia sale del mismo
          // bolsillo del último pago, y solo si le alcanza
          const ultimo = directos[directos.length - 1];
          if (!ultimo) {
            return c.json({ error: 'Este gasto se pagó con abonos. Para subirle el monto, devuélvelo a PDT y agrega el abono.' }, 409);
          }
          const falta = faltaDeFondos(await leerBolsillos(db, uid), [{ ...ultimo, monto: delta }]);
          if (falta) return c.json({ error: falta }, 409);
          sentencias.push(db.prepare('UPDATE pagos SET monto = monto + ?3 WHERE id = ?2 AND usuario_id = ?1')
            .bind(uid, ultimo.id, delta));
          cargados.push({ origen: ultimo.origen, origen_id: ultimo.origen_id });
        } else {
          // Bajarlo: se devuelve la diferencia empezando por el último pago
          let porDevolver = -delta;
          const totalDirecto = directos.reduce((s, p) => s + p.monto, 0);
          if (totalDirecto + TOL < porDevolver) {
            return c.json({ error: `No puede quedar por debajo de lo que ya tiene abonado (${pesos(act.monto - totalDirecto)})` }, 409);
          }
          for (const p of [...directos].reverse()) {
            if (porDevolver < TOL) break;
            const quita = Math.min(p.monto, porDevolver);
            porDevolver -= quita;
            sentencias.push(p.monto - quita < TOL
              ? db.prepare('DELETE FROM pagos WHERE id = ?2 AND usuario_id = ?1').bind(uid, p.id)
              : db.prepare('UPDATE pagos SET monto = monto - ?3 WHERE id = ?2 AND usuario_id = ?1').bind(uid, p.id, quita));
          }
        }
      }
    }

    sentencias.push(db.prepare(`
      UPDATE movimientos SET anio = ?3, mes = ?4, tipo = ?5, monto = ?6, concepto = ?7, nota = ?8
      WHERE id = ?2 AND usuario_id = ?1 AND estado = ?9 AND tipo = ?10`)
      .bind(uid, id, n(b.anio), n(b.mes), b.tipo, nuevo, t(b.concepto), t(b.nota), act.estado, act.tipo));
    const iActualizar = sentencias.length - 1;
    if (cargados.length || esBolsillo) {
      sentencias.push(afirmar(db, HAY_SOBREGIRO, uid, esBolsillo ? [{ origen: 'ingreso', origen_id: id }] : cargados));
    }
    sentencias.push(afirmar(db, HAY_GASTO_DESCUADRADO, uid, [id]));
    const { r, rechazo } = await escribir(c, sentencias);
    if (rechazo) return rechazo;
    if (!r[iActualizar].meta.changes) return c.json({ error: HUBO_CAMBIOS }, 409);
    return c.json({ ok: true });
  }

  // DELETE /api/movimientos/:id con la funcionalidad activa
  async function eliminar(c, id) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const mov = await db.prepare('SELECT id, tipo, concepto FROM movimientos WHERE id = ?1 AND usuario_id = ?2')
      .bind(id, uid).first();
    if (!mov) return c.json({ ok: true });
    if (mov.tipo === 'ingreso') {
      const u = await usadoDeIngreso(db, uid, id);
      if (u.usado > TOL) {
        return c.json({
          error: `No se puede eliminar: ${ingresoConPagos(mov, u).toLowerCase()}. ` +
            'Primero mueve esos pagos a otro bolsillo o devuelve esos gastos a PDT.',
          con_pagos: true,
        }, 409);
      }
    }
    const { rechazo } = await escribir(c, [
      // al borrar un gasto, su plata vuelve a los bolsillos de donde salió
      db.prepare('DELETE FROM pagos WHERE usuario_id = ?1 AND movimiento_id = ?2').bind(uid, id),
      db.prepare('DELETE FROM movimiento_items WHERE usuario_id = ?1 AND movimiento_id = ?2').bind(uid, id),
      db.prepare('DELETE FROM movimientos WHERE usuario_id = ?1 AND id = ?2').bind(uid, id),
      afirmar(db, HAY_SOBREGIRO, uid, [{ origen: 'ingreso', origen_id: id }]),
    ]);
    return rechazo || c.json({ ok: true });
  }

  // ========================================================== abonos
  // El abono con su gasto, y si entra en la cuenta estricta: los abonos de
  // antes de activar (en un mes histórico y sin pagos) se dejan como estaban.
  async function leerAbono(db, uid, itemId) {
    const it = await db.prepare(`
      SELECT i.id, i.movimiento_id, i.fecha, i.monto, m.estado, m.tipo, m.anio, m.mes
      FROM movimiento_items i JOIN movimientos m ON m.id = i.movimiento_id AND m.usuario_id = ?1
      WHERE i.id = ?2 AND i.usuario_id = ?1`).bind(uid, itemId).first();
    if (!it) return null;
    const [desde, pagos] = await Promise.all([
      leerDesde(db, uid),
      db.prepare('SELECT id, origen, origen_id, monto FROM pagos WHERE usuario_id = ?1 AND item_id = ?2 ORDER BY id')
        .bind(uid, itemId).all(),
    ]);
    const estricto = pagos.results.length > 0 || (desde && it.anio * 100 + it.mes >= desde);
    return { ...it, pagos: pagos.results, estricto };
  }
  const CERRADO = 'Este gasto ya está en OK. Devuélvelo a PDT para cambiar sus abonos.';

  // POST /api/movimientos/:id/items con la funcionalidad activa. `b` ya pasó validarParcial.
  async function crearAbono(c, movId, b) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const mov = await db.prepare('SELECT id, tipo, estado FROM movimientos WHERE id = ?1 AND usuario_id = ?2')
      .bind(movId, uid).first();
    if (!mov) return c.json({ error: 'Movimiento no encontrado' }, 404);
    if (mov.tipo !== 'gasto') return c.json({ error: 'Solo los gastos llevan abonos' }, 400);
    if (mov.estado === 'OK') return c.json({ error: CERRADO }, 409);
    const monto = n(b.monto);
    const f = leerFecha(t(b.fecha), hoy());
    if (f.error) return c.json({ error: f.error }, 400);
    const sigueEnPdt = "EXISTS (SELECT 1 FROM movimientos WHERE id = ?2 AND usuario_id = ?1 AND tipo = 'gasto' AND estado = 'PDT')";
    const insertar = db.prepare(`
      INSERT INTO movimiento_items (usuario_id, movimiento_id, fecha, concepto, monto)
      SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${sigueEnPdt}`).bind(uid, movId, t(b.fecha), t(b.concepto), monto);
    if (monto <= TOL) { // un abono de $ 0 no mueve plata: no necesita bolsillo
      const r = await insertar.run();
      if (!r.meta.changes) return c.json({ error: HUBO_CAMBIOS }, 409);
      return c.json({ id: r.meta.last_row_id }, 201);
    }
    const leido = leerBolsillo(b);
    if (leido.error) return c.json({ error: leido.error }, 400);
    const pago = { ...leido.bolsillo, monto };
    const falta = faltaDeFondos(await leerBolsillos(db, uid), [pago]);
    if (falta) return c.json({ error: falta }, 409);
    // El abono y su pago van juntos, bajo la MISMA condición: o entran los dos
    // o ninguno. El pago se cuelga del abono más nuevo de ese gasto, que dentro
    // de la transacción es el que se acaba de crear.
    const { r, rechazo } = await escribir(c, [
      insertar,
      db.prepare(`
        INSERT INTO pagos (usuario_id, movimiento_id, item_id, origen, origen_id, monto, fecha)
        SELECT ?1, ?2, (SELECT MAX(id) FROM movimiento_items WHERE usuario_id = ?1 AND movimiento_id = ?2),
               ?3, ?4, ?5, ?6
        WHERE ${sigueEnPdt}`).bind(uid, movId, pago.origen, pago.origen_id, monto, f.fecha),
      afirmar(db, HAY_SOBREGIRO, uid, [leido.bolsillo]),
      db.prepare(`
        INSERT INTO pagos (usuario_id, movimiento_id, origen, origen_id, monto, fecha)
        SELECT 0, 0, 'ingreso', 0, 0, '' WHERE EXISTS (
          SELECT 1 FROM movimiento_items i WHERE i.usuario_id = ?1 AND i.movimiento_id = ?2
            AND i.id = (SELECT MAX(id) FROM movimiento_items WHERE usuario_id = ?1 AND movimiento_id = ?2)
            AND ABS(i.monto - ${SQL_PAGADO_DEL_ABONO('i')}) >= ${TOL})`).bind(uid, movId),
      afirmar(db, HAY_GASTO_DESCUADRADO, uid, [movId]),
    ]);
    if (rechazo) return rechazo;
    if (!r[0].meta.changes) return c.json({ error: HUBO_CAMBIOS }, 409);
    return c.json({ id: r[0].meta.last_row_id }, 201);
  }

  // PUT /api/movimientos/items/:itemId. Devuelve null si ese abono no entra en
  // la cuenta estricta: ahí sigue valiendo la edición de siempre.
  async function editarAbono(c, itemId, b) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const it = await leerAbono(db, uid, itemId);
    if (!it) return c.json({ error: 'Abono no encontrado' }, 404);
    if (!it.estricto) return null;
    if (it.estado === 'OK') return c.json({ error: CERRADO }, 409);
    const monto = n(b.monto);
    const f = leerFecha(t(b.fecha), hoy());
    if (f.error) return c.json({ error: f.error }, 400);
    const sentencias = [
      db.prepare('UPDATE movimiento_items SET fecha = ?3, concepto = ?4, monto = ?5 WHERE id = ?2 AND usuario_id = ?1')
        .bind(uid, itemId, t(b.fecha), t(b.concepto), monto),
      db.prepare('DELETE FROM pagos WHERE usuario_id = ?1 AND item_id = ?2').bind(uid, itemId),
    ];
    if (monto > TOL) {
      // Si no dice otro bolsillo, sigue saliendo del que ya salía
      const leido = b.origen === undefined && it.pagos.length
        ? { bolsillo: { origen: it.pagos[0].origen, origen_id: it.pagos[0].origen_id } }
        : leerBolsillo(b);
      if (leido.error) return c.json({ error: leido.error }, 400);
      const pago = { ...leido.bolsillo, monto };
      // lo que este abono ya le había cobrado a ese bolsillo se le devuelve antes de cobrarle
      const aFavor = new Map();
      for (const p of it.pagos) aFavor.set(claveDe(p), (aFavor.get(claveDe(p)) || 0) + p.monto);
      const falta = faltaDeFondos(await leerBolsillos(db, uid), [pago], aFavor);
      if (falta) return c.json({ error: falta }, 409);
      sentencias.push(
        db.prepare(`${SQL_INSERTAR_PAGOS}`).bind(uid, JSON.stringify([
          { ...pago, movimiento_id: it.movimiento_id, item_id: itemId, fecha: f.fecha }])),
        afirmar(db, HAY_SOBREGIRO, uid, [leido.bolsillo]));
    }
    sentencias.push(
      afirmar(db, HAY_ABONO_DESCUADRADO, uid, [itemId]),
      afirmar(db, HAY_GASTO_DESCUADRADO, uid, [it.movimiento_id]));
    const { rechazo } = await escribir(c, sentencias);
    return rechazo || c.json({ ok: true });
  }

  // DELETE /api/movimientos/items/:itemId. null = fuera de la cuenta estricta.
  async function eliminarAbono(c, itemId) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const it = await leerAbono(db, uid, itemId);
    if (!it) return c.json({ ok: true });
    if (!it.estricto) return null;
    if (it.estado === 'OK') return c.json({ error: CERRADO }, 409);
    const { rechazo } = await escribir(c, [
      db.prepare('DELETE FROM pagos WHERE usuario_id = ?1 AND item_id = ?2').bind(uid, itemId),
      db.prepare('DELETE FROM movimiento_items WHERE usuario_id = ?1 AND id = ?2').bind(uid, itemId),
      afirmar(db, HAY_GASTO_DESCUADRADO, uid, [it.movimiento_id]),
    ]);
    return rechazo || c.json({ ok: true });
  }

  // PUT /api/pagos/:id — mover un pago a otro bolsillo
  async function moverPago(c, pagoId, b) {
    const db = c.env.DB;
    const uid = c.get('userId');
    if (!(await activos(c))) return c.json({ error: 'Ruta no encontrada' }, 404);
    const pago = await db.prepare('SELECT id, origen, origen_id, monto FROM pagos WHERE id = ?2 AND usuario_id = ?1')
      .bind(uid, pagoId).first();
    if (!pago) return c.json({ error: 'Pago no encontrado' }, 404);
    const leido = leerBolsillo(b);
    if (leido.error) return c.json({ error: leido.error }, 400);
    if (claveDe(leido.bolsillo) === claveDe(pago)) return c.json({ ok: true });
    const falta = faltaDeFondos(await leerBolsillos(db, uid), [{ ...leido.bolsillo, monto: pago.monto }]);
    if (falta) return c.json({ error: falta }, 409);
    const { r, rechazo } = await escribir(c, [
      db.prepare('UPDATE pagos SET origen = ?3, origen_id = ?4 WHERE id = ?2 AND usuario_id = ?1 AND monto = ?5')
        .bind(uid, pagoId, leido.bolsillo.origen, leido.bolsillo.origen_id, pago.monto),
      afirmar(db, HAY_SOBREGIRO, uid, [leido.bolsillo]),
    ]);
    if (rechazo) return rechazo;
    if (!r[0].meta.changes) return c.json({ error: HUBO_CAMBIOS }, 409);
    return c.json({ ok: true });
  }

  // ========================================================== varios a la vez
  // POST /api/movimientos/lote/editar cuando cambia el estado o el monto. El
  // concepto solo no pasa por aquí: no toca plata.
  async function loteEditar(c, ids, cambios, b) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const cambiaEstado = cambios.estado !== null;
    const cambiaMonto = cambios.monto !== null;
    if ((cambiaEstado && cambiaMonto) || cambios.concepto !== null) {
      return c.json({ error: 'Con «Plata por bolsillos» activa, el estado y el monto se cambian de a uno por vez' }, 400);
    }
    const lista = JSON.stringify(ids);
    const { results: movs } = await db.prepare(`
      SELECT m.id, m.tipo, m.estado, m.monto, m.concepto, m.anio, m.mes, m.recibido_el,
             ${SQL_ABONADO('m')} AS abonado,
             (SELECT COUNT(*) FROM pagos p WHERE p.movimiento_id = m.id) AS pagos,
             ${SQL_USADO("'ingreso'", 'm.id')} AS usado
      FROM movimientos m WHERE m.usuario_id = ?1 AND m.id IN (SELECT value FROM json_each(?2))`).bind(uid, lista).all();
    const enIds = 'usuario_id = ?1 AND id IN (SELECT value FROM json_each(?2))';
    const clavesDeIngresos = movs.filter((m) => m.tipo === 'ingreso').map((m) => ({ origen: 'ingreso', origen_id: m.id }));
    const nombres = (xs) => xs.slice(0, 3).map((m) => `"${m.concepto}"`).join(', ') + (xs.length > 3 ? '…' : '');
    const cambiados = (r, ...indices) => indices.reduce((s, i) => s + (r[i].meta.changes || 0), 0);

    if (cambiaMonto) {
      const desde = await leerDesde(db, uid);
      const pagados = movs.filter((m) => m.tipo === 'gasto' && m.estado === 'OK' &&
        (m.pagos > 0 || (desde && m.anio * 100 + m.mes >= desde)));
      if (pagados.length) {
        return c.json({
          error: `${cuantos(pagados.length, 'ya está pagado', 'ya están pagados')} (${nombres(pagados)}): ` +
            'cámbiales el monto uno por uno o devuélvelos antes a PDT.',
        }, 409);
      }
      const cortos = movs.filter((m) => m.tipo === 'ingreso' && m.usado > cambios.monto + TOL);
      if (cortos.length) {
        return c.json({ error: `Con ${nombres(cortos)} ya pagaste más de ${pesos(cambios.monto)}: no puede quedar en menos` }, 409);
      }
      const { r, rechazo } = await escribir(c, [
        db.prepare(`UPDATE movimientos SET monto = ?3 WHERE ${enIds}`).bind(uid, lista, cambios.monto),
        afirmar(db, HAY_SOBREGIRO, uid, clavesDeIngresos),
        afirmar(db, HAY_GASTO_DESCUADRADO, uid, ids),
      ]);
      return rechazo || c.json({ cambiados: cambiados(r, 0) });
    }

    if (cambios.estado === 'PDT') {
      const usados = movs.filter((m) => m.tipo === 'ingreso' && m.estado === 'OK' && m.usado > TOL);
      if (usados.length) {
        return c.json({
          error: `No se pueden devolver a PDT: con ${nombres(usados)} ya pagaste gastos. ` +
            'Primero mueve esos pagos a otro bolsillo o devuelve esos gastos a PDT.',
          con_pagos: true,
        }, 409);
      }
      const { r, rechazo } = await escribir(c, [
        db.prepare(`DELETE FROM pagos WHERE usuario_id = ?1 AND item_id IS NULL
                    AND movimiento_id IN (SELECT value FROM json_each(?2))`).bind(uid, lista),
        db.prepare(`UPDATE movimientos SET estado = 'PDT' WHERE ${enIds} AND tipo = 'gasto' AND estado = 'OK'`)
          .bind(uid, lista),
        db.prepare(`UPDATE movimientos SET estado = 'PDT', recibido_el = NULL
                    WHERE ${enIds} AND tipo = 'ingreso' AND estado = 'OK'`).bind(uid, lista),
        afirmar(db, HAY_SOBREGIRO, uid, clavesDeIngresos),
        afirmar(db, HAY_GASTO_DESCUADRADO, uid, ids),
      ]);
      return rechazo || c.json({ cambiados: cambiados(r, 1, 2) });
    }

    // A OK: los ingresos quedan recibidos y los gastos se pagan todos con UN
    // bolsillo, que tiene que alcanzar para la suma de lo que les falta
    const f = leerFecha(b.fecha, hoy());
    if (f.error) return c.json({ error: f.error }, 400);
    const porPagar = movs.filter((m) => m.tipo === 'gasto' && m.estado === 'PDT');
    const excedidos = porPagar.filter((m) => m.monto - m.abonado < -TOL);
    if (excedidos.length) {
      return c.json({
        error: `${cuantos(excedidos.length, 'lleva', 'llevan')} abonos por más que su monto (${nombres(excedidos)}): ` +
          'márcalos desde su fila, donde se pueden cerrar en lo pagado.',
      }, 409);
    }
    const total = porPagar.reduce((s, m) => s + Math.max(0, m.monto - m.abonado), 0);
    const sentencias = [];
    let bolsillo = null;
    if (total > TOL) {
      const leido = leerBolsillo(b.pago);
      if (leido.error) return c.json({ error: leido.error }, 400);
      bolsillo = leido.bolsillo;
      const falta = faltaDeFondos(await leerBolsillos(db, uid), [{ ...bolsillo, monto: total }]);
      if (falta) return c.json({ error: `${falta}. Para pagar con varios bolsillos, márcalos de a uno.` }, 409);
      sentencias.push(db.prepare(`
        INSERT INTO pagos (usuario_id, movimiento_id, item_id, origen, origen_id, monto, fecha)
        SELECT ?1, m.id, NULL, ?3, ?4, m.monto - ${SQL_ABONADO('m')}, ?5
        FROM movimientos m
        WHERE m.usuario_id = ?1 AND m.id IN (SELECT value FROM json_each(?2)) AND m.tipo = 'gasto' AND m.estado = 'PDT'
          AND m.monto - ${SQL_ABONADO('m')} > ${TOL}`).bind(uid, lista, bolsillo.origen, bolsillo.origen_id, f.fecha));
    }
    const iGastos = sentencias.length;
    sentencias.push(
      db.prepare(`UPDATE movimientos SET estado = 'OK' WHERE ${enIds} AND tipo = 'gasto' AND estado = 'PDT'`)
        .bind(uid, lista),
      db.prepare(`UPDATE movimientos SET estado = 'OK', recibido_el = ?3
                  WHERE ${enIds} AND tipo = 'ingreso' AND estado = 'PDT'`).bind(uid, lista, f.fecha));
    if (bolsillo) sentencias.push(afirmar(db, HAY_SOBREGIRO, uid, [bolsillo]));
    sentencias.push(afirmar(db, HAY_GASTO_DESCUADRADO, uid, ids));
    const { r, rechazo } = await escribir(c, sentencias);
    return rechazo || c.json({ cambiados: cambiados(r, iGastos, iGastos + 1) });
  }

  // Antes de borrar varios: los ingresos con los que ya se pagó algo no se
  // pueden ir. Devuelve la respuesta 409, o null si se puede seguir.
  async function impedirBorrado(c, ids) {
    const { results } = await c.env.DB.prepare(`
      SELECT m.concepto FROM movimientos m
      WHERE m.usuario_id = ?1 AND m.tipo = 'ingreso' AND m.id IN (SELECT value FROM json_each(?2))
        AND ${SQL_USADO("'ingreso'", 'm.id')} > ${TOL}`).bind(c.get('userId'), JSON.stringify(ids)).all();
    if (!results.length) return null;
    const nombres = results.slice(0, 3).map((m) => `"${m.concepto}"`).join(', ') + (results.length > 3 ? '…' : '');
    return c.json({
      error: `No se pueden eliminar: con ${nombres} ya pagaste gastos. ` +
        'Primero mueve esos pagos a otro bolsillo o devuelve esos gastos a PDT.',
      con_pagos: true,
    }, 409);
  }

  // Las sentencias de pagos de una baja masiva y de su restauración. Valen
  // para cualquier cuenta: sin la funcionalidad activa simplemente no hay pagos.
  const borrarPagosDe = (db, uid, lista) => db.prepare(`
    DELETE FROM pagos WHERE usuario_id = ?1 AND movimiento_id IN (SELECT value FROM json_each(?2))
    RETURNING id, movimiento_id, item_id, origen, origen_id, monto, fecha`).bind(uid, lista);
  const afirmarBorrado = (db, uid, ids) =>
    afirmar(db, HAY_SOBREGIRO, uid, ids.map((id) => ({ origen: 'ingreso', origen_id: id })));
  function restaurarPagos(db, uid, pagos, idsDeMovimientos) {
    const claves = [...new Map(pagos.map((p) => [claveDe(p), { origen: p.origen, origen_id: p.origen_id }])).values()];
    return [
      db.prepare(`
        INSERT INTO pagos (id, usuario_id, movimiento_id, item_id, origen, origen_id, monto, fecha)
        SELECT json_extract(value, '$.id'), ?1, json_extract(value, '$.movimiento_id'), json_extract(value, '$.item_id'),
               json_extract(value, '$.origen'), json_extract(value, '$.origen_id'), json_extract(value, '$.monto'),
               json_extract(value, '$.fecha')
        FROM json_each(?2)`).bind(uid, JSON.stringify(pagos)),
      // la plata de esos pagos tiene que seguir en sus bolsillos
      afirmar(db, HAY_SOBREGIRO, uid, claves),
      afirmar(db, HAY_GASTO_DESCUADRADO, uid, idsDeMovimientos),
    ];
  }

  // ========================================================== punto de partida
  // Lo que hay del mes de arranque en adelante: lo recibido (que serán los
  // bolsillos) y lo ya pagado (que hay que decir de dónde salió).
  async function leerArranque(c) {
    const db = c.env.DB;
    const uid = c.get('userId');
    const fecha = hoy();
    const periodo = parseInt(fecha.slice(0, 4), 10) * 100 + parseInt(fecha.slice(5, 7), 10);
    const conMensajeria = await tieneModulo(c, 'mensajeria');
    const vacio = Promise.resolve({ results: [] });
    const [ingresos, mensajeria, abonos, restos, excedidos, franjas] = await Promise.all([
      db.prepare(`SELECT id, concepto, monto, anio, mes FROM movimientos
                  WHERE usuario_id = ?1 AND tipo = 'ingreso' AND estado = 'OK' AND anio * 100 + mes >= ?2
                  ORDER BY anio, mes, id`).bind(uid, periodo).all(),
      !conMensajeria ? vacio : db.prepare(`
        SELECT CAST(strftime('%Y%m', fecha) AS INTEGER) AS periodo,
               SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE -monto END) AS neto
        FROM mensajeria_items WHERE usuario_id = ?1 AND CAST(strftime('%Y%m', fecha) AS INTEGER) >= ?2
        GROUP BY 1 ORDER BY 1`).bind(uid, periodo).all(),
      db.prepare(`SELECT i.id AS item_id, i.movimiento_id, i.monto, i.fecha, i.concepto AS abono, m.concepto, m.anio, m.mes
                  FROM movimiento_items i JOIN movimientos m ON m.id = i.movimiento_id
                  WHERE m.usuario_id = ?1 AND m.tipo = 'gasto' AND m.anio * 100 + m.mes >= ?2 AND i.monto > ${TOL}
                  ORDER BY i.fecha, i.id`).bind(uid, periodo).all(),
      db.prepare(`SELECT m.id AS movimiento_id, m.concepto, m.anio, m.mes, m.monto - ${SQL_ABONADO('m')} AS monto
                  FROM movimientos m
                  WHERE m.usuario_id = ?1 AND m.tipo = 'gasto' AND m.estado = 'OK' AND m.anio * 100 + m.mes >= ?2
                    AND m.monto - ${SQL_ABONADO('m')} > ${TOL}
                  ORDER BY m.anio, m.mes, m.id`).bind(uid, periodo).all(),
      db.prepare(`SELECT m.id, m.concepto, m.monto, ${SQL_ABONADO('m')} AS abonado FROM movimientos m
                  WHERE m.usuario_id = ?1 AND m.tipo = 'gasto' AND m.estado = 'OK' AND m.anio * 100 + m.mes >= ?2
                    AND ${SQL_ABONADO('m')} > m.monto + ${TOL}`).bind(uid, periodo).all(),
      !conMensajeria ? vacio : db.prepare('SELECT id, nombre, monto FROM franjas WHERE usuario_id = ?1 ORDER BY id')
        .bind(uid).all(),
    ]);
    const recibido = [
      ...mensajeria.results.map((m) => ({
        origen: 'mensajeria', origen_id: m.periodo, nombre: 'Mensajería',
        anio: Math.floor(m.periodo / 100), mes: m.periodo % 100, monto: m.neto,
      })),
      ...ingresos.results.map((m) => ({ origen: 'ingreso', origen_id: m.id, nombre: m.concepto, anio: m.anio, mes: m.mes, monto: m.monto })),
    ];
    const pagado = [
      ...abonos.results.map((a) => ({ ...a, fecha: a.fecha && a.fecha <= fecha ? a.fecha : fecha })),
      ...restos.results.map((r) => ({ ...r, item_id: null, abono: null, fecha })),
    ];
    return { periodo, hoy: fecha, con_mensajeria: conMensajeria, franjas: franjas.results, recibido, pagado, excedidos: excedidos.results };
  }

  async function verArranque(c) {
    if (await activos(c)) return c.json({ error: 'Ya está activa en esta cuenta' }, 409);
    return c.json(await leerArranque(c));
  }

  // POST /api/bolsillos/activar { en_mano, asignacion }
  // asignacion: [{ movimiento_id, item_id, pagos: [{ origen, origen_id, monto }] }], una entrada por
  // cada fila de `pagado` (y una con movimiento_id 'ajuste' si hay que crear el gasto de ajuste).
  // El saldo inicial todavía no existe: se le nombra con origen 'inicial'.
  async function activar(c) {
    const db = c.env.DB;
    const uid = c.get('userId');
    if (await activos(c)) return c.json({ error: 'Ya está activa en esta cuenta' }, 409);
    const b = await c.req.json().catch(() => ({}));
    const enMano = b && b.en_mano;
    if (typeof enMano !== 'number' || !isFinite(enMano) || enMano < 0) {
      return c.json({ error: 'Falta decir cuánta plata tienes hoy' }, 400);
    }
    const a = await leerArranque(c);
    const totalRecibido = a.recibido.reduce((s, x) => s + x.monto, 0);
    const totalPagado = a.pagado.reduce((s, x) => s + x.monto, 0);
    const saldo = enMano + totalPagado - totalRecibido;
    const anio = Math.floor(a.periodo / 100);
    const mes = a.periodo % 100;

    // Lo que hay que cubrir (lo ya pagado, más el ajuste si falta plata) ...
    const porCubrir = new Map(a.pagado.map((p) => [`${p.movimiento_id}:${p.item_id === null ? '' : p.item_id}`, p]));
    if (saldo < -TOL) porCubrir.set('ajuste:', { movimiento_id: 'ajuste', item_id: null, monto: -saldo, fecha: a.hoy });
    // ... y con qué: lo recibido, más el saldo inicial si sobra
    const fondos = new Map(a.recibido.map((r) => [claveDe(r), r.monto]));
    if (saldo > TOL) fondos.set('inicial:0', saldo);

    const asignacion = Array.isArray(b.asignacion) ? b.asignacion : [];
    const NO_CUADRA = 'El punto de partida ya no corresponde a tus datos. Ábrelo de nuevo.';
    const filas = [];
    const cubierto = new Set();
    const cargado = new Map();
    for (const e of asignacion) {
      const k = e && typeof e === 'object' ? `${e.movimiento_id}:${e.item_id === null || e.item_id === undefined ? '' : e.item_id}` : null;
      const cubre = k && porCubrir.get(k);
      if (!cubre || cubierto.has(k) || !Array.isArray(e.pagos) || !e.pagos.length) return c.json({ error: NO_CUADRA }, 409);
      cubierto.add(k);
      let suma = 0;
      const vistos = new Set();
      for (const p of e.pagos) {
        const origen = p && p.origen;
        const origenId = origen === 'inicial' ? 0 : p && p.origen_id;
        const kb = `${origen}:${origenId}`;
        if (!fondos.has(kb) || vistos.has(kb) || typeof p.monto !== 'number' || !isFinite(p.monto) || p.monto <= 0) {
          return c.json({ error: NO_CUADRA }, 409);
        }
        vistos.add(kb);
        suma += p.monto;
        cargado.set(kb, (cargado.get(kb) || 0) + p.monto);
        filas.push({ movimiento_id: cubre.movimiento_id, item_id: cubre.item_id, origen, origen_id: origenId, monto: p.monto, fecha: cubre.fecha });
      }
      if (Math.abs(suma - cubre.monto) >= TOL) return c.json({ error: NO_CUADRA }, 409);
    }
    if (cubierto.size !== porCubrir.size) {
      return c.json({ error: 'Falta decir de dónde salió la plata de algo que ya pagaste' }, 400);
    }
    for (const [kb, monto] of cargado) {
      if (monto > Math.max(fondos.get(kb), 0) + TOL) {
        return c.json({ error: 'A un bolsillo se le está cargando más de lo que tiene' }, 409);
      }
    }

    const elSaldo = `(SELECT MAX(id) FROM movimientos WHERE usuario_id = ?1 AND tipo = 'ingreso' AND concepto = '${CONCEPTO_SALDO}' AND recibido_el = ?3)`;
    const elAjuste = `(SELECT MAX(id) FROM movimientos WHERE usuario_id = ?1 AND tipo = 'gasto' AND concepto = '${CONCEPTO_AJUSTE}')`;
    const sentencias = [];
    if (saldo > TOL) {
      sentencias.push(db.prepare(`
        INSERT INTO movimientos (usuario_id, anio, mes, tipo, monto, concepto, estado, nota, recibido_el)
        VALUES (?1, ?2, ?3, 'ingreso', ?4, '${CONCEPTO_SALDO}', 'OK', ?5, ?6)`)
        .bind(uid, anio, mes, saldo, 'La plata que ya tenías al activar «Plata por bolsillos»', a.hoy));
    } else if (saldo < -TOL) {
      sentencias.push(db.prepare(`
        INSERT INTO movimientos (usuario_id, anio, mes, tipo, monto, concepto, estado, nota)
        VALUES (?1, ?2, ?3, 'gasto', ?4, '${CONCEPTO_AJUSTE}', 'OK', ?5)`)
        .bind(uid, anio, mes, -saldo, 'Diferencia entre lo que tenías y lo que decían tus registros al activar «Plata por bolsillos»'));
    }
    sentencias.push(
      // los ingresos ya recibidos del arranque en adelante pasan a ser bolsillos
      db.prepare(`UPDATE movimientos SET recibido_el = ?3
                  WHERE usuario_id = ?1 AND tipo = 'ingreso' AND estado = 'OK' AND recibido_el IS NULL
                    AND anio * 100 + mes >= ?2`).bind(uid, a.periodo, a.hoy),
      // un gasto en OK con más abonado que su monto queda en lo que de verdad se pagó
      db.prepare(`UPDATE movimientos SET monto = ${SQL_ABONADO('movimientos')}
                  WHERE usuario_id = ?1 AND tipo = 'gasto' AND estado = 'OK' AND anio * 100 + mes >= ?2
                    AND ${SQL_ABONADO('movimientos')} > monto + ${TOL}`).bind(uid, a.periodo),
      db.prepare(`INSERT INTO ajustes (usuario_id, clave, valor) VALUES (?1, 'bolsillos_desde', ?2)
                  ON CONFLICT (usuario_id, clave) DO UPDATE SET valor = ?2`).bind(uid, String(a.periodo)),
      db.prepare('INSERT OR IGNORE INTO usuario_modulos (usuario_id, modulo) VALUES (?1, ?2)').bind(uid, MODULO_BOLSILLOS));
    if (filas.length) {
      sentencias.push(db.prepare(`
        INSERT INTO pagos (usuario_id, movimiento_id, item_id, origen, origen_id, monto, fecha)
        SELECT ?1,
               CASE WHEN json_extract(value, '$.movimiento_id') = 'ajuste' THEN ${elAjuste}
                    ELSE json_extract(value, '$.movimiento_id') END,
               json_extract(value, '$.item_id'),
               CASE WHEN json_extract(value, '$.origen') = 'inicial' THEN 'ingreso' ELSE json_extract(value, '$.origen') END,
               CASE WHEN json_extract(value, '$.origen') = 'inicial' THEN ${elSaldo}
                    ELSE json_extract(value, '$.origen_id') END,
               json_extract(value, '$.monto'), json_extract(value, '$.fecha')
        FROM json_each(?2)`).bind(uid, JSON.stringify(filas), a.hoy));
    }
    // Se arranca con TODA la cuenta alineada, o no se arranca
    sentencias.push(afirmarCuenta(db, uid));
    const { rechazo } = await escribir(c, sentencias, NO_CUADRA);
    if (rechazo) return rechazo;
    return c.json({ ok: true, desde: a.periodo, saldo_inicial: saldo });
  }

  // Desactivar: se borra el registro de dónde salió cada pago. Los movimientos
  // no se tocan (el «Saldo inicial» queda como un ingreso más). Si se vuelve a
  // activar, se parte de cero con un punto de partida nuevo.
  async function desactivar(c) {
    const db = c.env.DB;
    const uid = c.get('userId');
    await db.batch([
      db.prepare('DELETE FROM pagos WHERE usuario_id = ?1').bind(uid),
      db.prepare('UPDATE movimientos SET recibido_el = NULL WHERE usuario_id = ?1 AND recibido_el IS NOT NULL').bind(uid),
      db.prepare("DELETE FROM ajustes WHERE usuario_id = ?1 AND clave = 'bolsillos_desde'").bind(uid),
      db.prepare('DELETE FROM usuario_modulos WHERE usuario_id = ?1 AND modulo = ?2').bind(uid, MODULO_BOLSILLOS),
    ]);
    return c.json({ ok: true, activo: false });
  }

  // ¿Hay pagos hechos con plata de mensajería? Mientras los haya no se puede
  // desactivar Mensajería: esos bolsillos desaparecerían con sus pagos colgando.
  async function hayPagosDeMensajeria(c) {
    if (!(await activos(c))) return false;
    const f = await c.env.DB.prepare("SELECT 1 AS x FROM pagos WHERE usuario_id = ?1 AND origen = 'mensajeria' LIMIT 1")
      .bind(c.get('userId')).first();
    return !!f;
  }

  return {
    activos, escribir, verEstado, verPagos, verRevision, cambiarEstado, crear, editar, eliminar,
    crearAbono, editarAbono, eliminarAbono, moverPago, loteEditar, impedirBorrado,
    borrarPagosDe, afirmarBorrado, restaurarPagos, verArranque, activar, desactivar, hayPagosDeMensajeria,
  };
}
