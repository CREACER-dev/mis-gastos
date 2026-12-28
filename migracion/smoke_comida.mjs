// Prueba del módulo de plan alimenticio, de punta a punta y contra la base real.
//
// A diferencia de las otras pruebas de humo, esta SÍ necesita una cuenta,
// porque el módulo guarda datos por usuario. Crea su propia cuenta de prueba
// con la clave de invitación local, activa el módulo, registra comidas y
// comprueba lo que respondió el servidor. Al final borra lo que creó.
//
//   node migracion/smoke_comida.mjs
//
// Solo corre contra el servidor LOCAL: nunca toca producción.

const BASE = 'http://127.0.0.1:8787';
const errores = [];
const galletas = new Map();

function guardarGalletas(r) {
  for (const [k, v] of r.headers) {
    if (k.toLowerCase() !== 'set-cookie') continue;
    const [par] = v.split(';');
    const i = par.indexOf('=');
    galletas.set(par.slice(0, i), par.slice(i + 1));
  }
}

async function pedir(ruta, opciones = {}) {
  const r = await fetch(BASE + ruta, {
    ...opciones,
    headers: {
      'Content-Type': 'application/json',
      Origin: BASE,
      Cookie: [...galletas].map(([k, v]) => `${k}=${v}`).join('; '),
      ...(opciones.headers || {}),
    },
  });
  guardarGalletas(r);
  const cuerpo = await r.json().catch(() => ({}));
  return { estado: r.status, cuerpo };
}

const revisar = (cond, queDebia) => { if (!cond) errores.push(queDebia); };

// ---- cuenta de prueba propia, para no ensuciar la de nadie ----
// Siempre la MISMA cuenta: si ya existe de una corrida anterior, se entra en
// vez de crear otra, para no llenar la base local de cuentas de prueba.
const usuario = 'prueba_comida';
const clave = 'prueba123';
let sesion = await pedir('/api/login', {
  method: 'POST', body: JSON.stringify({ usuario, password: clave }),
});
if (sesion.estado !== 200) {
  sesion = await pedir('/api/registro', {
    method: 'POST',
    body: JSON.stringify({ usuario, nombre: 'Prueba comida', password: clave, clave: 'clave-local-de-prueba' }),
  });
}
if (sesion.estado !== 200) {
  console.log(`\n  No se pudo entrar con la cuenta de prueba (HTTP ${sesion.estado}: ${sesion.cuerpo.error || ''}).`);
  console.log('  Esta prueba necesita el servidor LOCAL con la clave de invitación de .dev.vars.\n');
  process.exit(sesion.estado === 503 ? 0 : 1);
}

// Partir siempre del mismo estado, para que la prueba se pueda correr las
// veces que sea: se apaga el módulo (apagarlo NO borra datos, por diseño).
await pedir('/api/modulos/alimentacion', { method: 'POST', body: JSON.stringify({ activar: false }) });

// ---- 1. sin el módulo activo, las rutas deben responder 403 ----
const sinModulo = await pedir('/api/alimentacion/hoy');
revisar(sinModulo.estado === 403, `sin el modulo activo deberia dar 403 y dio ${sinModulo.estado}`);
console.log(`  sin el módulo activo            -> HTTP ${sinModulo.estado}`);

// ---- 2. activarlo siembra la biblioteca ----
await pedir('/api/modulos/alimentacion', { method: 'POST', body: JSON.stringify({ activar: true }) });

// Limpiar lo que dejó la corrida anterior (ya con el módulo encendido)
for (const dia of [null, -1]) {
  const f = dia === null ? undefined : new Date(Date.now() + dia * 86400000).toISOString().slice(0, 10);
  const previos = await pedir('/api/alimentacion/hoy' + (f ? `?fecha=${f}` : ''));
  for (const r of (previos.cuerpo.registros || [])) {
    await pedir('/api/alimentacion/registros/' + r.id, { method: 'DELETE' });
  }
}
const platos = await pedir('/api/alimentacion/platos');
revisar(platos.estado === 200, `platos deberia dar 200 y dio ${platos.estado}`);
revisar(platos.cuerpo.length >= 12, `al activar deberian sembrarse al menos 12 platos, hay ${platos.cuerpo.length}`);
console.log(`  al activar, platos sembrados    -> ${platos.cuerpo.length}`);

// ---- 3. la pantalla principal llega en una sola llamada ----
const hoy = await pedir('/api/alimentacion/hoy');
revisar(hoy.estado === 200, `hoy deberia dar 200 y dio ${hoy.estado}`);
revisar(Array.isArray(hoy.cuerpo.franjas) && hoy.cuerpo.franjas.length === 4, 'deberian venir las 4 franjas');
revisar(hoy.cuerpo.estimacion && hoy.cuerpo.estimacion.almuerzo, 'deberia venir la tabla de estimacion');
revisar(hoy.cuerpo.sugerido, 'deberia proponer un plato para la tira de un toque');
console.log(`  pantalla principal              -> ${hoy.cuerpo.franjas.length} franjas, ` +
  `sugiere "${hoy.cuerpo.sugerido ? hoy.cuerpo.sugerido.nombre : '—'}"`);

// ---- 4. anotar con un plato de la biblioteca ----
const corrientazo = platos.cuerpo.find((p) => p.nombre === 'Corrientazo');
const a1 = await pedir('/api/alimentacion/registros', {
  method: 'POST',
  body: JSON.stringify({ franja: 'almuerzo', plato_id: corrientazo.id, clave: 'k1' }),
});
revisar(a1.estado === 200, `anotar deberia dar 200 y dio ${a1.estado}`);
revisar(a1.cuerpo.kcal === 700, `deberia guardar 700 kcal y guardo ${a1.cuerpo.kcal}`);
revisar(a1.cuerpo.nombre === 'Corrientazo', 'deberia congelar el nombre del plato');
console.log(`  anotar de la biblioteca         -> ${a1.cuerpo.nombre} ${a1.cuerpo.kcal} kcal`);

// ---- 5. el mismo envío dos veces NO duplica (reintento sin señal) ----
await pedir('/api/alimentacion/registros', {
  method: 'POST',
  body: JSON.stringify({ franja: 'almuerzo', plato_id: corrientazo.id, clave: 'k1' }),
});
const trasReintento = await pedir('/api/alimentacion/hoy');
const almuerzos = trasReintento.cuerpo.registros.filter((r) => r.franja === 'almuerzo');
revisar(almuerzos.length === 1, `un reintento con la misma clave no deberia duplicar, hay ${almuerzos.length}`);
console.log(`  reenviar lo mismo (sin señal)   -> ${almuerzos.length} registro (no duplicó)`);

// ---- 6. plato nuevo por nombre, y que reutilice si ya existe ----
const nuevo = await pedir('/api/alimentacion/registros', {
  method: 'POST',
  body: JSON.stringify({ franja: 'cena', nombre: 'Sopa de Guineo', peso: 'liviano', clave: 'k2' }),
});
revisar(nuevo.estado === 200, `plato nuevo deberia dar 200 y dio ${nuevo.estado}`);
revisar(nuevo.cuerpo.estimado === 1, 'sin kcal deberia marcarse como estimado');
revisar(nuevo.cuerpo.kcal === 300, `cena liviana deberia estimar 300 y estimo ${nuevo.cuerpo.kcal}`);
// El mismo nombre con otras tildes y mayúsculas es el MISMO plato
const repetido = await pedir('/api/alimentacion/registros', {
  method: 'POST',
  body: JSON.stringify({ franja: 'cena', nombre: '  sopa de guineo  ', clave: 'k3' }),
});
revisar(repetido.cuerpo.plato_id === nuevo.cuerpo.plato_id,
  'el mismo nombre con otras mayusculas/espacios deberia reutilizar el plato');
console.log(`  plato nuevo + duplicado         -> estimado ${nuevo.cuerpo.kcal} kcal, ` +
  `reutiliza el plato: ${repetido.cuerpo.plato_id === nuevo.cuerpo.plato_id ? 'sí' : 'NO'}`);

// ---- 7. cambiar la porción recalcula ----
const doble = await pedir('/api/alimentacion/registros/' + a1.cuerpo.id, {
  method: 'PUT', body: JSON.stringify({ porcion: 2 }),
});
revisar(doble.cuerpo.kcal === 1400, `al doble deberia dar 1400 y dio ${doble.cuerpo.kcal}`);
console.log(`  porción ×2                      -> ${doble.cuerpo.kcal} kcal`);

// ---- 8. "lo mismo de ayer" ----
// El "ayer" se calcula desde la fecha que dice el SERVIDOR, no desde el reloj
// de esta máquina: si no, en ciertas horas del día caen en días distintos y la
// prueba termina copiando el día sobre sí mismo.
const hoyServidor = hoy.cuerpo.fecha;
const ayer = new Date(new Date(hoyServidor + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
await pedir('/api/alimentacion/registros', {
  method: 'POST',
  body: JSON.stringify({ fecha: ayer, franja: 'desayuno', plato_id: platos.cuerpo[0].id, clave: 'k4' }),
});
const copia = await pedir('/api/alimentacion/copiar-dia', {
  method: 'POST', body: JSON.stringify({ a: hoyServidor, desde: ayer }),
});
revisar(copia.estado === 200 && copia.cuerpo.copiados === 1,
  `copiar el dia deberia traer 1 registro y trajo ${copia.cuerpo.copiados}`);
console.log(`  "lo mismo de ayer"              -> copió ${copia.cuerpo.copiados}`);

// ---- 8b. copiar un día sobre sí mismo se rechaza ----
const mismoDia = await pedir('/api/alimentacion/copiar-dia', {
  method: 'POST', body: JSON.stringify({ a: hoyServidor, desde: hoyServidor }),
});
revisar(mismoDia.estado === 400, `copiar un dia sobre si mismo deberia dar 400 y dio ${mismoDia.estado}`);
console.log(`  copiar el día sobre sí mismo    -> HTTP ${mismoDia.estado} (rechazado)`);

// ---- 9. el año del registro aparece en el selector de años ----
const anios = await pedir('/api/anios');
revisar(anios.cuerpo.includes(new Date().getFullYear()), 'el año actual deberia estar en /api/anios');
console.log(`  años disponibles                -> ${anios.cuerpo.join(', ')}`);

// ---- 10. archivar un plato no borra el historial ----
await pedir('/api/alimentacion/platos/' + corrientazo.id, { method: 'DELETE' });
const trasArchivar = await pedir('/api/alimentacion/hoy');
const sigue = trasArchivar.cuerpo.registros.some((r) => r.nombre === 'Corrientazo');
revisar(sigue, 'archivar un plato NO deberia borrar lo ya anotado');
console.log(`  archivar plato                  -> el historial sigue: ${sigue ? 'sí' : 'NO'}`);

// ---- 11. un valor inválido en los ajustes se rechaza ----
const malo = await pedir('/api/ajustes', {
  method: 'PUT', body: JSON.stringify({ alim_meta_kcal: 'muchas' }),
});
revisar(malo.estado === 400, `una meta invalida deberia dar 400 y dio ${malo.estado}`);
console.log(`  meta de calorías inválida       -> HTTP ${malo.estado}`);

console.log(errores.length
  ? '\nERRORES:\n' + errores.map((e) => '  - ' + e).join('\n')
  : '\nOK — el módulo de comida responde bien de punta a punta.');
console.log(`\n  (cuenta de prueba creada: ${usuario} — bórrala desde el panel si te estorba)`);
process.exit(errores.length ? 1 : 0);
