import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { crearBolsillos, MODULO_BOLSILLOS, SQL_PAGOS_DEL_MOVIMIENTO, SQL_ORIGEN_DEL_ABONO } from './bolsillos.js';

const app = new Hono();

// ============================================================ autenticación
const COOKIE = 'sesion';
const DURACION_MS = 30 * 24 * 3600 * 1000; // 30 días
const enc = new TextEncoder();

// Sin secreto configurado la app NO funciona (nunca usar un valor por defecto:
// cualquiera que leyera el código podría falsificar sesiones).
function secretoDe(env) {
  return env.SESSION_SECRET || null;
}

// ---- firma de la cookie de sesión (HMAC) ----
async function hmac(secreto, datos) {
  const clave = await crypto.subtle.importKey(
    'raw', enc.encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const firma = await crypto.subtle.sign('HMAC', clave, enc.encode(datos));
  return btoa(String.fromCharCode(...new Uint8Array(firma)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function igualesSeguro(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let dif = 0;
  for (let i = 0; i < a.length; i++) dif |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return dif === 0;
}

// El token va ligado al hash de la contraseña: al cambiarla o restablecerla,
// todas las sesiones anteriores de ese usuario quedan inválidas al instante.
async function crearToken(env, userId, passHash) {
  const cuerpo = `${userId}.${Date.now() + DURACION_MS}`;
  return `${cuerpo}.${await hmac(secretoDe(env), `${cuerpo}.${passHash}`)}`;
}

// Devuelve la fila del usuario si la cookie es válida y vigente; si no, null
async function sesionDeToken(c, token) {
  if (!token || !secretoDe(c.env)) return null;
  const partes = token.split('.');
  if (partes.length !== 3) return null;
  const [uidStr, expStr, firma] = partes;
  if (!/^\d+$/.test(uidStr) || !/^\d+$/.test(expStr) || Number(expStr) < Date.now()) return null;
  const u = await c.env.DB.prepare(
    'SELECT id, usuario, nombre, es_admin, bloqueado, pass_hash, pass_salt FROM usuarios WHERE id = ?1')
    .bind(parseInt(uidStr, 10)).first();
  if (!u || u.bloqueado === 1) return null; // bloqueado: sus sesiones mueren al instante
  const esperada = await hmac(secretoDe(c.env), `${uidStr}.${expStr}.${u.pass_hash}`);
  return igualesSeguro(esperada, firma) ? u : null;
}

function cookieOpts() {
  return { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: DURACION_MS / 1000 };
}

// ---- hash de contraseñas (PBKDF2, WebCrypto) ----
const PBKDF2_ITER = 100000;

function bufToHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function hexToBuf(hex) {
  const a = new Uint8Array(hex.length / 2);
  for (let i = 0; i < a.length; i++) a[i] = parseInt(hex.substr(i * 2, 2), 16);
  return a;
}
async function hashPassword(password, saltHex) {
  const salt = saltHex ? hexToBuf(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const clave = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' }, clave, 256);
  return { hash: bufToHex(bits), salt: bufToHex(salt) };
}
async function passwordValida(password, saltHex, hashHex) {
  if (!saltHex || !hashHex) return false;
  const { hash } = await hashPassword(password, saltHex);
  return igualesSeguro(hash, hashHex);
}

// ---- cabeceras de seguridad de las respuestas del API.
// Los archivos estáticos las reciben desde public/_headers, porque no pasan
// por el Worker (ver run_worker_first en wrangler.jsonc); estas son para las
// respuestas JSON, que sí pasan por aquí.
app.use('/api/*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Las respuestas del API llevan datos de la familia: que no se cacheen.
  c.header('Cache-Control', 'no-store');
});

// ---- defensa extra anti-CSRF: peticiones que modifican datos deben venir
// del propio sitio (SameSite=Lax en la cookie ya protege; esto es un refuerzo)
app.use('/api/*', async (c, next) => {
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(c.req.method)) {
    const origen = c.req.header('Origin');
    if (origen && origen !== new URL(c.req.url).origin) {
      return c.json({ error: 'Origen no permitido' }, 403);
    }
  }
  return next();
});

// ---- freno de fuerza bruta: tras 8 intentos fallidos, 15 minutos de bloqueo
const MAX_FALLOS = 8;
const BLOQUEO_MS = 15 * 60 * 1000;
// Se crea una fila de intentos por CADA nombre tecleado, exista la cuenta o no,
// y solo se borra cuando ese usuario entra bien. Para nombres inventados la fila
// se quedaba para siempre, así que se purgan al día de su último intento.
const PURGA_INTENTOS_MS = 24 * 3600 * 1000;

// ---- rutas públicas de auth ----
app.post('/api/login', async (c) => {
  if (!secretoDe(c.env)) return c.json({ error: 'SESSION_SECRET sin configurar' }, 500);
  const b = await c.req.json().catch(() => ({}));
  const usuario = (b.usuario || '').trim().toLowerCase().slice(0, 40);
  const ahora = Date.now();
  const intento = await c.env.DB.prepare(
    'SELECT fallos, bloqueado_hasta FROM intentos_login WHERE usuario = ?1').bind(usuario).first();
  if (intento?.bloqueado_hasta && intento.bloqueado_hasta > ahora) {
    const min = Math.ceil((intento.bloqueado_hasta - ahora) / 60000);
    return c.json({ error: `Demasiados intentos. Espera ${min} minuto(s) e inténtalo de nuevo` }, 429);
  }
  const u = await c.env.DB.prepare('SELECT * FROM usuarios WHERE usuario = ?1').bind(usuario).first();
  if (!u || !(await passwordValida(b.password || '', u.pass_salt, u.pass_hash))) {
    const fallos = (intento?.fallos || 0) + 1;
    const bloqueo = fallos >= MAX_FALLOS ? ahora + BLOQUEO_MS : null;
    await c.env.DB.batch([
      c.env.DB.prepare(`
        INSERT INTO intentos_login (usuario, fallos, bloqueado_hasta, actualizado)
        VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT (usuario) DO UPDATE SET fallos = ?2, bloqueado_hasta = ?3, actualizado = ?4`)
        .bind(usuario, bloqueo ? 0 : fallos, bloqueo, ahora),
      // Aprovechamos el viaje para barrer la basura: filas que ya no bloquean a
      // nadie y llevan más de un día quietas. Así la tabla no crece sin freno y
      // no hace falta ninguna tarea programada.
      c.env.DB.prepare(`
        DELETE FROM intentos_login
        WHERE actualizado IS NOT NULL AND actualizado < ?1
          AND (bloqueado_hasta IS NULL OR bloqueado_hasta < ?2)`)
        .bind(ahora - PURGA_INTENTOS_MS, ahora),
    ]);
    await new Promise((r) => setTimeout(r, 400)); // frena adivinanzas rápidas
    return c.json({ error: 'Usuario o contraseña incorrectos' }, 401);
  }
  if (u.bloqueado === 1) {
    return c.json({ error: 'Tu cuenta está bloqueada. Habla con el administrador' }, 403);
  }
  await c.env.DB.prepare('DELETE FROM intentos_login WHERE usuario = ?1').bind(usuario).run();
  setCookie(c, COOKIE, await crearToken(c.env, u.id, u.pass_hash), cookieOpts());
  return c.json({ ok: true, usuario: u.usuario, nombre: u.nombre });
});

app.post('/api/registro', async (c) => {
  if (!secretoDe(c.env)) return c.json({ error: 'SESSION_SECRET sin configurar' }, 500);
  // Clave de invitación OBLIGATORIA: si no está configurada en el servidor,
  // el registro queda cerrado (nunca abierto por accidente).
  if (!c.env.CLAVE_INVITACION) {
    return c.json({ error: 'El registro está cerrado (CLAVE_INVITACION sin configurar)' }, 503);
  }
  const b = await c.req.json().catch(() => ({}));
  if (!igualesSeguro(b.clave || '', c.env.CLAVE_INVITACION)) {
    await new Promise((r) => setTimeout(r, 400));
    return c.json({ error: 'Clave de invitación incorrecta' }, 403);
  }
  const usuario = (b.usuario || '').trim().toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(usuario)) {
    return c.json({ error: 'El usuario debe tener 3 a 20 caracteres: letras, números o guion bajo' }, 400);
  }
  if ((b.password || '').length < 6) {
    return c.json({ error: 'La contraseña debe tener al menos 6 caracteres' }, 400);
  }
  const existe = await c.env.DB.prepare('SELECT id FROM usuarios WHERE usuario = ?1').bind(usuario).first();
  if (existe) return c.json({ error: 'Ese usuario ya existe, elige otro' }, 409);

  const nombre = t(b.nombre) || usuario;
  const total = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM usuarios').first();
  const esPrimero = (total?.n || 0) === 0; // el primer usuario es el administrador
  const { hash, salt } = await hashPassword(b.password);
  const r = await c.env.DB.prepare(
    'INSERT INTO usuarios (usuario, nombre, pass_hash, pass_salt, creado, es_admin) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(usuario, nombre, hash, salt, new Date().toISOString(), esPrimero ? 1 : 0).run();
  const uid = r.meta.last_row_id;
  // El primer usuario que se registra adopta los datos traídos del Excel
  // (los que quedaron sin dueño, usuario_id NULL).
  if (esPrimero) {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE movimientos SET usuario_id = ?1 WHERE usuario_id IS NULL').bind(uid),
      c.env.DB.prepare('UPDATE deudas SET usuario_id = ?1 WHERE usuario_id IS NULL').bind(uid),
      c.env.DB.prepare('UPDATE mensajeria_items SET usuario_id = ?1 WHERE usuario_id IS NULL').bind(uid),
      c.env.DB.prepare('UPDATE movimiento_items SET usuario_id = ?1 WHERE usuario_id IS NULL').bind(uid),
      c.env.DB.prepare('UPDATE franjas SET usuario_id = ?1 WHERE usuario_id IS NULL').bind(uid),
    ]);
  }
  setCookie(c, COOKIE, await crearToken(c.env, uid, hash), cookieOpts());
  return c.json({ ok: true, usuario, nombre });
});

app.post('/api/logout', (c) => {
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});

// ---- middleware: exige sesión y expone el usuario a cada ruta ----
app.use('/api/*', async (c, next) => {
  const p = c.req.path;
  if (p === '/api/login' || p === '/api/registro') return next();
  const u = await sesionDeToken(c, getCookie(c, COOKIE));
  if (!u) return c.json({ error: 'Sesión requerida' }, 401);
  c.set('userId', u.id);
  c.set('sesion', u);
  return next();
});

// ---- funcionalidades opcionales (módulos): catálogo y activación por usuario
const MODULOS = {
  mensajeria: {
    nombre: 'Mensajería (trabajo en moto o carro)',
    descripcion: 'Calendario diario del trabajo de mensajería o transporte: registras ingresos, ' +
      'gastos del vehículo y otros gastos por día, llevas el arqueo de dónde está la plata, y el ' +
      'neto del mes entra solo como ingreso en Movimientos.',
  },
  alimentacion: {
    nombre: 'Plan alimenticio',
    descripcion: 'Anota lo que comes en un toque: cada plato que registras una vez queda ' +
      'como un botón para la próxima. Arranca con platos colombianos ya cargados, y funciona ' +
      'con o sin meta de calorías. Es una libreta con sumas: la app no recomienda qué comer.',
  },
  // Esta no se enciende con el interruptor de siempre: necesita su punto de
  // partida (POST /api/bolsillos/activar). Ver src/bolsillos.js.
  [MODULO_BOLSILLOS]: {
    nombre: 'Plata por bolsillos (de dónde sale la plata)',
    descripcion: 'Lleva la cuenta de dónde sale la plata de cada gasto: cada ingreso que recibes es un ' +
      'bolsillo y, al pagar, dices de cuál salió. Ningún gasto queda pagado sin origen y de ningún ' +
      'bolsillo sale más de lo que tiene, así que siempre sabes cuánto te queda de cada ingreso.',
  },
};

async function modulosDe(c) {
  const { results } = await c.env.DB.prepare(
    'SELECT modulo FROM usuario_modulos WHERE usuario_id = ?1').bind(c.get('userId')).all();
  return new Set(results.map((r) => r.modulo));
}

async function tieneModulo(c, modulo) {
  const r = await c.env.DB.prepare(
    'SELECT 1 AS x FROM usuario_modulos WHERE usuario_id = ?1 AND modulo = ?2')
    .bind(c.get('userId'), modulo).first();
  return !!r;
}

app.get('/api/sesion', async (c) => {
  const u = c.get('sesion');
  const modulos = await modulosDe(c);
  // `hoy` viene del servidor a propósito: el reloj del teléfono puede estar mal
  // configurado, y hay funcionalidades donde la fecha forma parte de la llave.
  // Una sola fuente de verdad para "qué día es", en hora de Colombia.
  return c.json({ ok: true, usuario: u.usuario, nombre: u.nombre, es_admin: u.es_admin === 1,
                  modulos: [...modulos], hoy: ahoraBogota().fecha });
});

app.get('/api/modulos', async (c) => {
  const activos = await modulosDe(c);
  return c.json(Object.entries(MODULOS).map(([id, m]) => ({ id, ...m, activo: activos.has(id) })));
});

app.post('/api/modulos/:id', async (c) => {
  const id = c.req.param('id');
  if (!MODULOS[id]) return c.json({ error: 'Funcionalidad desconocida' }, 404);
  const b = await c.req.json().catch(() => ({}));
  if (id === MODULO_BOLSILLOS) {
    // Activarla exige el punto de partida; desactivarla sí borra algo (de dónde
    // salió cada pago), así que las dos cosas las resuelve su propio código
    if (b.activar) return c.json({ error: 'Esta funcionalidad se activa con su punto de partida' }, 400);
    return B.desactivar(c);
  }
  if (id === 'mensajeria' && !b.activar && (await B.hayPagosDeMensajeria(c))) {
    return c.json({
      error: 'Tienes pagos hechos con plata de Mensajería. Mientras «Plata por bolsillos» esté activa, Mensajería no se puede desactivar.',
    }, 409);
  }
  if (b.activar) {
    await c.env.DB.prepare('INSERT OR IGNORE INTO usuario_modulos (usuario_id, modulo) VALUES (?1, ?2)')
      .bind(c.get('userId'), id).run();
    // Al encender una funcionalidad no debe quedar una pantalla vacía pidiendo
    // que la llenes: eso es justo donde la gente abandona.
    if (id === 'alimentacion') await sembrarPlatos(c);
  } else {
    // Desactivar solo oculta la funcionalidad: los datos se conservan
    await c.env.DB.prepare('DELETE FROM usuario_modulos WHERE usuario_id = ?1 AND modulo = ?2')
      .bind(c.get('userId'), id).run();
  }
  return c.json({ ok: true, activo: !!b.activar });
});

// ---- administración (solo el administrador) ----
function esAdmin(c) {
  return c.get('sesion').es_admin === 1;
}

// Contraseña temporal legible (sin caracteres ambiguos como l, 1, o, 0)
function generarTemporal() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const arr = crypto.getRandomValues(new Uint8Array(8));
  return [...arr].map((x) => abc[x % abc.length]).join('');
}

app.get('/api/admin/usuarios', async (c) => {
  if (!esAdmin(c)) return c.json({ error: 'Solo el administrador puede ver esto' }, 403);
  const { results } = await c.env.DB.prepare(
    'SELECT id, usuario, nombre, es_admin, bloqueado, creado FROM usuarios ORDER BY es_admin DESC, id').all();
  return c.json({ yo: c.get('userId'), usuarios: results, principal: await idCuentaPrincipal(c) });
});

// La CUENTA PRINCIPAL es la primera que se registró: la dueña de los datos.
// Es intocable (no se puede bloquear, ni eliminar, ni dejar de ser
// administradora), para que nombrar a un segundo administrador nunca pueda
// volverse en su contra.
async function idCuentaPrincipal(c) {
  const f = await c.env.DB.prepare('SELECT MIN(id) AS id FROM usuarios').first();
  return f && f.id != null ? f.id : null;
}

// Busca al usuario objetivo y verifica que se le pueda tocar
async function objetivoAdmin(c) {
  const id = parseInt(c.req.param('id'), 10);
  const u = await c.env.DB.prepare('SELECT id, usuario, nombre, es_admin FROM usuarios WHERE id = ?1')
    .bind(id).first();
  if (!u) return { error: c.json({ error: 'Usuario no encontrado' }, 404) };
  if (u.es_admin === 1) return { error: c.json({ error: 'No se puede modificar al administrador' }, 400) };
  // Segunda barrera: aunque la cuenta principal se quedara sin el rol de
  // administradora, sigue sin poderse bloquear ni eliminar.
  if (u.id === await idCuentaPrincipal(c)) {
    return { error: c.json({ error: 'La cuenta principal no se puede bloquear ni eliminar' }, 400) };
  }
  return { u };
}

app.post('/api/admin/usuarios/:id/bloquear', async (c) => {
  if (!esAdmin(c)) return c.json({ error: 'Solo el administrador puede hacer esto' }, 403);
  const { u, error } = await objetivoAdmin(c);
  if (error) return error;
  const b = await c.req.json().catch(() => ({}));
  const bloquear = b.bloquear ? 1 : 0;
  // La condición "no es administrador" se repite DENTRO del UPDATE: si solo
  // estuviera en objetivoAdmin, dos peticiones a la vez (bloquear + nombrar
  // admin) podrían cruzarse y dejar una cuenta bloqueada Y administradora, un
  // estado que la app da por imposible y del que no se puede salir.
  const r = await c.env.DB.prepare(
    'UPDATE usuarios SET bloqueado = ?1 WHERE id = ?2 AND es_admin = 0').bind(bloquear, u.id).run();
  if (!r.meta || r.meta.changes === 0) {
    return c.json({ error: 'No se puede bloquear a un administrador' }, 400);
  }
  return c.json({ ok: true, usuario: u.usuario, bloqueado: bloquear === 1 });
});

app.delete('/api/admin/usuarios/:id', async (c) => {
  if (!esAdmin(c)) return c.json({ error: 'Solo el administrador puede hacer esto' }, 403);
  const { u, error } = await objetivoAdmin(c);
  if (error) return error;
  // Baja definitiva: la cuenta y TODOS sus datos
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM pagos WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM movimiento_items WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM movimientos WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM deudas WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM mensajeria_items WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM franjas WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM usuario_modulos WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM ajustes WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM alim_platos WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM alim_registros WHERE usuario_id = ?1').bind(u.id),
    c.env.DB.prepare('DELETE FROM intentos_login WHERE usuario = ?1').bind(u.usuario),
    c.env.DB.prepare('DELETE FROM usuarios WHERE id = ?1').bind(u.id),
  ]);
  return c.json({ ok: true, usuario: u.usuario });
});

// Nombrar (o quitar) administradores. Es la red de seguridad para las
// contraseñas: con DOS administradores, si uno olvida la suya el otro se la
// puede restablecer. Con uno solo no habría forma de recuperar la cuenta.
app.post('/api/admin/usuarios/:id/admin', async (c) => {
  if (!esAdmin(c)) return c.json({ error: 'Solo el administrador puede hacer esto' }, 403);
  const id = parseInt(c.req.param('id'), 10);
  if (!Number.isInteger(id)) return c.json({ error: 'Usuario no encontrado' }, 404);
  const u = await c.env.DB.prepare(
    'SELECT id, usuario, nombre, es_admin, bloqueado FROM usuarios WHERE id = ?1').bind(id).first();
  if (!u) return c.json({ error: 'Usuario no encontrado' }, 404);
  const b = await c.req.json().catch(() => ({}));
  const admin = b.admin ? 1 : 0;

  if (admin === 1 && u.bloqueado === 1) {
    return c.json({ error: 'Primero hay que desbloquear la cuenta' }, 400);
  }

  if (admin === 0) {
    const principal = await idCuentaPrincipal(c);
    if (u.id === principal) {
      return c.json({ error: 'La cuenta principal siempre es administradora' }, 400);
    }
    // Quitarle el rol a OTRO administrador solo lo puede hacer la cuenta
    // principal. Si no, un segundo administrador podría degradar al dueño de
    // los datos y, ya sin el escudo de es_admin, eliminarle la cuenta entera.
    if (u.es_admin === 1 && u.id !== c.get('userId') && c.get('userId') !== principal) {
      return c.json({ error: 'Solo la cuenta principal puede quitarle el rol a otro administrador' }, 403);
    }
  }

  // La condición del último administrador va DENTRO del UPDATE: si fuera una
  // consulta aparte, dos peticiones simultáneas podrían pasarla a la vez y
  // dejar la app sin ningún administrador.
  // Las dos condiciones van DENTRO del UPDATE, no en consultas aparte:
  //  - "no está bloqueada" evita que una petición simultánea de bloqueo deje la
  //    cuenta bloqueada Y administradora a la vez;
  //  - el conteo evita que dos renuncias a la vez dejen la app sin ningún admin.
  const r = await c.env.DB.prepare(
    `UPDATE usuarios SET es_admin = ?1 WHERE id = ?2
       AND (?1 = 0 OR bloqueado = 0)
       AND (?1 = 1 OR (SELECT COUNT(*) FROM usuarios WHERE es_admin = 1) > 1)`)
    .bind(admin, u.id).run();
  if (!r.meta || r.meta.changes === 0) {
    return c.json({
      error: admin === 1
        ? 'No se pudo nombrar administradora: la cuenta acaba de ser bloqueada'
        : 'No puedes quitar al único administrador: nadie podría recuperar las contraseñas',
    }, 400);
  }
  return c.json({ ok: true, usuario: u.usuario, nombre: u.nombre, es_admin: admin === 1 });
});

app.post('/api/admin/usuarios/:id/reset', async (c) => {
  if (!esAdmin(c)) return c.json({ error: 'Solo el administrador puede hacer esto' }, 403);
  const id = parseInt(c.req.param('id'), 10);
  if (!Number.isInteger(id)) return c.json({ error: 'Usuario no encontrado' }, 404);
  const objetivo = await c.env.DB.prepare(
    'SELECT id, usuario, nombre, es_admin FROM usuarios WHERE id = ?1').bind(id).first();
  if (!objetivo) return c.json({ error: 'Usuario no encontrado' }, 404);
  // Restablecer una contraseña devuelve la clave nueva en claro: es, de hecho,
  // apoderarse de esa cuenta. Por eso la cuenta principal queda fuera del
  // alcance de la app (se recupera con migracion/recuperar_clave.mjs, que exige
  // acceso a la cuenta de Cloudflare) y solo ella puede restablecer a otro
  // administrador.
  const principal = await idCuentaPrincipal(c);
  if (objetivo.id === principal) {
    return c.json({
      error: 'La contraseña de la cuenta principal no se restablece desde la app. Se recupera desde el computador con el comando: npm run recuperar-clave',
    }, 403);
  }
  if (objetivo.es_admin === 1 && objetivo.id !== c.get('userId') && c.get('userId') !== principal) {
    return c.json({ error: 'Solo la cuenta principal puede restablecer la contraseña de otro administrador' }, 403);
  }
  const temporal = generarTemporal();
  const { hash, salt } = await hashPassword(temporal);
  await c.env.DB.prepare('UPDATE usuarios SET pass_hash = ?1, pass_salt = ?2 WHERE id = ?3')
    .bind(hash, salt, id).run();
  return c.json({ ok: true, usuario: objetivo.usuario, nombre: objetivo.nombre, temporal });
});

app.post('/api/cambiar-password', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const u = c.get('sesion');
  if (!(await passwordValida(b.actual || '', u.pass_salt, u.pass_hash))) {
    return c.json({ error: 'La contraseña actual no es correcta' }, 403);
  }
  if ((b.nueva || '').length < 6) {
    return c.json({ error: 'La nueva contraseña debe tener al menos 6 caracteres' }, 400);
  }
  const { hash, salt } = await hashPassword(b.nueva);
  await c.env.DB.prepare('UPDATE usuarios SET pass_hash = ?1, pass_salt = ?2 WHERE id = ?3')
    .bind(hash, salt, u.id).run();
  // Este dispositivo sigue conectado con cookie nueva; los demás quedan fuera
  setCookie(c, COOKIE, await crearToken(c.env, u.id, hash), cookieOpts());
  return c.json({ ok: true });
});

// ============================================================ utilidades
const n = (v) => (typeof v === 'number' && isFinite(v) ? v : Number(v) || 0);
const t = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// «Plata por bolsillos»: las reglas de dónde sale la plata de cada gasto viven
// en src/bolsillos.js. Las rutas de movimientos le pasan el control cuando la
// cuenta tiene esa funcionalidad activa; para las demás cuentas nada cambia.
const B = crearBolsillos({ n, t, hoy: () => ahoraBogota().fecha, tieneModulo });

// ============================================================ resumen
app.get('/api/anios', async (c) => {
  const uid = c.get('userId');
  const { results } = await c.env.DB.prepare(`
    SELECT anio FROM (
      SELECT DISTINCT anio FROM movimientos WHERE usuario_id = ?1
      UNION SELECT DISTINCT anio FROM deudas WHERE usuario_id = ?1
      UNION SELECT DISTINCT CAST(strftime('%Y', fecha) AS INTEGER) FROM mensajeria_items WHERE usuario_id = ?1
      UNION SELECT DISTINCT CAST(strftime('%Y', fecha) AS INTEGER) FROM alim_registros WHERE usuario_id = ?1
    ) ORDER BY anio DESC`).bind(uid).all();
  // El año actual y el siguiente siempre están disponibles, tengan datos o no:
  // así se puede presupuestar el año entrante desde ya, y el 1 de enero el año
  // nuevo aparece solo, sin que nadie tenga que "crearlo".
  const actual = new Date().getFullYear();
  const anios = new Set(results.map((r) => r.anio));
  anios.add(actual);
  anios.add(actual + 1);
  return c.json([...anios].sort((a, b) => b - a));
});

app.get('/api/resumen', async (c) => {
  const uid = c.get('userId');
  const anio = parseInt(c.req.query('anio'), 10) || new Date().getFullYear();
  const conMensajeria = await tieneModulo(c, 'mensajeria');
  const vacio = Promise.resolve({ results: [] });
  const [meses, deudas, mensajeria, serie, mensNeto] = await Promise.all([
    c.env.DB.prepare(`
      SELECT mes,
             SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE 0 END) AS ingresos,
             SUM(CASE WHEN tipo = 'gasto' THEN monto ELSE 0 END) AS gastos,
             SUM(CASE WHEN tipo = 'gasto' AND estado = 'PDT' THEN monto ELSE 0 END) AS gastos_pdt
      FROM movimientos WHERE anio = ?1 AND usuario_id = ?2 GROUP BY mes ORDER BY mes`).bind(anio, uid).all(),
    c.env.DB.prepare(`
      SELECT COUNT(*) AS total, SUM(monto_total) AS monto, SUM(saldo) AS saldo,
             SUM(CASE WHEN estado = 'PDT' THEN 1 ELSE 0 END) AS pendientes
      FROM deudas WHERE anio = ?1 AND usuario_id = ?2`).bind(anio, uid).all(),
    !conMensajeria ? vacio : c.env.DB.prepare(`
      SELECT CAST(strftime('%m', fecha) AS INTEGER) AS mes,
             SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE 0 END) AS ingreso,
             SUM(CASE WHEN tipo = 'moto' THEN monto ELSE 0 END) AS moto,
             SUM(CASE WHEN tipo = 'otros' THEN monto ELSE 0 END) AS otros
      FROM mensajeria_items WHERE strftime('%Y', fecha) = ?1 AND usuario_id = ?2
      GROUP BY mes ORDER BY mes`).bind(String(anio), uid).all(),
    c.env.DB.prepare(`
      SELECT anio, mes,
             SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE 0 END) AS ingresos,
             SUM(CASE WHEN tipo = 'gasto' THEN monto ELSE 0 END) AS gastos
      FROM movimientos WHERE usuario_id = ?1 GROUP BY anio, mes ORDER BY anio, mes`).bind(uid).all(),
    !conMensajeria ? vacio : c.env.DB.prepare(`
      SELECT CAST(strftime('%Y', fecha) AS INTEGER) AS anio,
             CAST(strftime('%m', fecha) AS INTEGER) AS mes,
             SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE -monto END) AS neto
      FROM mensajeria_items WHERE usuario_id = ?1 GROUP BY anio, mes`).bind(uid).all(),
  ]);
  const mapaMeses = new Map(meses.results.map((m) => [m.mes, m]));
  const mapaSerie = new Map(serie.results.map((p) => [p.anio * 100 + p.mes, p]));
  for (const r of mensNeto.results) {
    if (r.anio === anio) {
      const m = mapaMeses.get(r.mes) || { mes: r.mes, ingresos: 0, gastos: 0, gastos_pdt: 0 };
      m.ingresos += r.neto;
      mapaMeses.set(r.mes, m);
    }
    const clave = r.anio * 100 + r.mes;
    const p = mapaSerie.get(clave) || { anio: r.anio, mes: r.mes, ingresos: 0, gastos: 0 };
    p.ingresos += r.neto;
    mapaSerie.set(clave, p);
  }
  return c.json({
    anio,
    meses: [...mapaMeses.values()].sort((a, b) => a.mes - b.mes),
    deudas: deudas.results[0] || {},
    mensajeria: mensajeria.results,
    serie: [...mapaSerie.values()].sort((a, b) => (a.anio * 100 + a.mes) - (b.anio * 100 + b.mes)),
  });
});

// ============================================================ movimientos

// Tope de seguridad, NO un límite de uso: la vista "Todos los años" debe
// devolver TODOS los movimientos, porque el panel de totales suma sobre las
// filas recibidas. Con un tope bajo los totales salían mal en silencio.
// Sirve solo para que una consulta no pueda crecer sin freno.
const TOPE_MOVIMIENTOS = 20000;

app.get('/api/movimientos', async (c) => {
  const uid = c.get('userId');
  const cond = ['usuario_id = ?1'];
  const args = [uid];
  const q = c.req.query();
  if (q.anio) { cond.push(`anio = ?${args.length + 1}`); args.push(parseInt(q.anio, 10)); }
  if (q.mes) { cond.push(`mes = ?${args.length + 1}`); args.push(parseInt(q.mes, 10)); }
  if (q.tipo) { cond.push(`tipo = ?${args.length + 1}`); args.push(q.tipo); }
  if (q.q) { cond.push(`(concepto LIKE ?${args.length + 1} OR nota LIKE ?${args.length + 1})`); args.push(`%${q.q}%`); }
  const modulos = await modulosDe(c);
  // Con «Plata por bolsillos» activa, cada gasto trae de dónde salió su plata
  const conBolsillos = modulos.has(MODULO_BOLSILLOS);
  const { results } = await c.env.DB.prepare(
    `SELECT m.*,
       (SELECT COUNT(*) FROM movimiento_items i WHERE i.movimiento_id = m.id) AS parciales,
       (SELECT COALESCE(SUM(monto), 0) FROM movimiento_items i WHERE i.movimiento_id = m.id) AS gastado
       ${conBolsillos ? ',' + SQL_PAGOS_DEL_MOVIMIENTO : ''}
     FROM movimientos m WHERE ${cond.join(' AND ')}
     ORDER BY anio DESC, mes DESC, monto DESC LIMIT ${TOPE_MOVIMIENTOS}`).bind(...args).all();
  if (conBolsillos) for (const f of results) f.pagos = JSON.parse(f.pagos || '[]');
  const filas = results;
  // Si algún día se alcanzara el tope, los totales volverían a mentir: lo
  // dejamos anotado en el log del Worker para enterarnos antes que el usuario.
  if (results.length >= TOPE_MOVIMIENTOS) {
    console.warn(`[movimientos] usuario ${uid} alcanzó el tope de ${TOPE_MOVIMIENTOS} filas: los totales quedarían incompletos`);
  }
  // Ingreso automático de mensajería (ver detalle en versiones previas): fila
  // virtual del neto mensual, en todos los meses del rango aunque sea $0.
  // Solo aplica si el usuario tiene activada la funcionalidad Mensajería.
  if (q.tipo !== 'gasto' && modulos.has('mensajeria')) {
    const condM = ['usuario_id = ?1'];
    const argsM = [uid];
    if (q.anio) { condM.push(`strftime('%Y', fecha) = ?${argsM.length + 1}`); argsM.push(String(parseInt(q.anio, 10))); }
    if (q.mes) { condM.push(`CAST(strftime('%m', fecha) AS INTEGER) = ?${argsM.length + 1}`); argsM.push(parseInt(q.mes, 10)); }
    const [agg, rango] = await Promise.all([
      c.env.DB.prepare(`
        SELECT CAST(strftime('%Y', fecha) AS INTEGER) AS anio,
               CAST(strftime('%m', fecha) AS INTEGER) AS mes,
               SUM(CASE WHEN tipo = 'ingreso' THEN monto ELSE -monto END) AS monto,
               COUNT(DISTINCT fecha) AS dias
        FROM mensajeria_items WHERE ${condM.join(' AND ')}
        GROUP BY anio, mes`).bind(...argsM).all(),
      c.env.DB.prepare('SELECT MIN(fecha) AS f FROM mensajeria_items WHERE usuario_id = ?1').bind(uid).all(),
    ]);
    const datos = new Map();
    for (const r of agg.results) datos.set(r.anio * 100 + r.mes, { monto: r.monto, dias: r.dias });
    const claves = new Set(datos.keys());
    const primera = rango.results[0] && rango.results[0].f;
    if (primera) {
      const inicio = parseInt(primera.slice(0, 4), 10) * 100 + parseInt(primera.slice(5, 7), 10);
      const hoy = new Date();
      const finHoy = hoy.getFullYear() * 100 + (hoy.getMonth() + 1);
      const finMov = results.reduce((max, m) => Math.max(max, m.anio * 100 + m.mes), 0);
      const fin = Math.max(finHoy, finMov);
      const filtroA = q.anio ? parseInt(q.anio, 10) : null;
      const filtroM = q.mes ? parseInt(q.mes, 10) : null;
      for (let y = Math.floor(inicio / 100); y <= Math.floor(fin / 100); y++) {
        if (filtroA && y !== filtroA) continue;
        for (let m = 1; m <= 12; m++) {
          const clave = y * 100 + m;
          if (clave < inicio || clave > fin) continue;
          if (filtroM && m !== filtroM) continue;
          claves.add(clave);
        }
      }
    }
    const texto = (q.q || '').toLowerCase();
    for (const clave of claves) {
      const d = datos.get(clave);
      const v = {
        id: null, virtual: true, anio: Math.floor(clave / 100), mes: clave % 100, tipo: 'ingreso',
        monto: d ? d.monto : 0, concepto: 'Mensajería (neto del mes)', estado: null,
        nota: d ? `Calculado automáticamente con ${d.dias} día(s) de la pestaña Mensajería`
                : 'Sin registros este mes todavía — se calcula desde la pestaña Mensajería',
      };
      if (!texto || `${v.concepto} ${v.nota}`.toLowerCase().includes(texto)) filas.push(v);
    }
    filas.sort((a, b) => b.anio - a.anio || b.mes - a.mes || b.monto - a.monto);
  }
  return c.json(filas);
});

// Un movimiento siempre está en OK (pagado o recibido) o en PDT (pendiente).
// "Sin marcar" dejó de existir como estado.
const ESTADOS_MOVIMIENTO = ['OK', 'PDT'];

function validarMovimiento(b) {
  if (!t(b.concepto) || !['ingreso', 'gasto'].includes(b.tipo)) {
    return 'Datos incompletos: concepto y tipo son obligatorios';
  }
  if (n(b.monto) < 0) return 'El monto no puede ser negativo';
  if (n(b.anio) < 2000 || n(b.anio) > 2100) return 'Año inválido';
  if (n(b.mes) < 1 || n(b.mes) > 12) return 'Mes inválido';
  if (!ESTADOS_MOVIMIENTO.includes(b.estado)) return 'El estado debe ser OK o PDT';
  return null;
}

app.post('/api/movimientos', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  // Lo que se crea sin decir el estado queda pendiente. Solo al crear: al
  // editar hay que decirlo, para no cambiar el de una fila sin querer.
  if (!t(b.estado)) b.estado = 'PDT';
  const error = validarMovimiento(b);
  if (error) return c.json({ error }, 400);
  if (await B.activos(c)) return B.crear(c, b);
  const r = await c.env.DB.prepare(`
    INSERT INTO movimientos (usuario_id, anio, mes, tipo, monto, concepto, estado, nota)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`)
    .bind(c.get('userId'), n(b.anio), n(b.mes), b.tipo, n(b.monto), t(b.concepto), b.estado, t(b.nota)).run();
  return c.json({ id: r.meta.last_row_id }, 201);
});

// Alta masiva: el mismo movimiento repetido en varios meses, o un mes copiado a
// otros. El cliente arma la lista (es la que le mostró al usuario antes de
// aceptar) y aquí entra TODA o no entra NADA: va en una sola sentencia, así que
// ni una fila inválida ni un fallo a medias dejan el lote a la mitad.
// Las filas viajan como JSON porque D1 admite 100 parámetros por consulta y, a
// 7 por movimiento, no cabrían ni 15.
const TOPE_LOTE = 1000;

app.post('/api/movimientos/lote', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const lista = Array.isArray(b?.movimientos) ? b.movimientos : [];
  if (!lista.length) return c.json({ error: 'No hay movimientos que crear' }, 400);
  if (lista.length > TOPE_LOTE) {
    return c.json({ error: `Son demasiados movimientos de una vez (máximo ${TOPE_LOTE})` }, 400);
  }
  // Con «Plata por bolsillos» activa, lo que se crea en bloque nace en PDT:
  // marcar algo como pagado es decir de qué bolsillo salió, y eso va de a uno.
  const todoEnPdt = await B.activos(c);
  const filas = [];
  for (const [i, m] of lista.entries()) {
    const fila = { ...m };
    if (!t(fila.estado)) fila.estado = 'PDT';
    const error = validarMovimiento(fila);
    if (error) return c.json({ error: `Movimiento ${i + 1} de ${lista.length}: ${error}` }, 400);
    if (todoEnPdt) fila.estado = 'PDT';
    filas.push({
      anio: n(fila.anio), mes: n(fila.mes), tipo: fila.tipo, monto: n(fila.monto),
      concepto: t(fila.concepto), estado: fila.estado, nota: t(fila.nota),
    });
  }
  const { results } = await c.env.DB.prepare(`
    INSERT INTO movimientos (usuario_id, anio, mes, tipo, monto, concepto, estado, nota)
    SELECT ?1, json_extract(value, '$.anio'), json_extract(value, '$.mes'), json_extract(value, '$.tipo'),
           json_extract(value, '$.monto'), json_extract(value, '$.concepto'), json_extract(value, '$.estado'),
           json_extract(value, '$.nota')
    FROM json_each(?2)
    RETURNING id`).bind(c.get('userId'), JSON.stringify(filas)).all();
  return c.json({ creados: results.length, ids: results.map((r) => r.id) }, 201);
});

// Los ids de una operación sobre varios movimientos: enteros positivos, sin
// repetir y con tope. Devuelve la lista limpia, o un texto con el motivo.
const idValido = (x) => Number.isInteger(x) && x > 0;
function idsDeLote(valor) {
  if (!Array.isArray(valor) || !valor.length) return 'No hay movimientos seleccionados';
  if (valor.length > TOPE_LOTE) return `Son demasiados movimientos de una vez (máximo ${TOPE_LOTE})`;
  if (!valor.every(idValido)) return 'Hay un movimiento que no se reconoce';
  return [...new Set(valor)];
}

// Edición masiva: el estado, el monto o el concepto de varios a la vez. Solo se
// toca lo que venga en `cambios`, y en una sola sentencia: cambian todos o
// ninguno. Responde cuántos cambió, que pueden ser menos de los pedidos si
// alguno ya no existía.
app.post('/api/movimientos/lote/editar', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const ids = idsDeLote(b?.ids);
  if (typeof ids === 'string') return c.json({ error: ids }, 400);
  const cambios = b.cambios && typeof b.cambios === 'object' ? b.cambios : {};
  const cambia = (campo) => cambios[campo] !== undefined && cambios[campo] !== null;
  if (!cambia('estado') && !cambia('monto') && !cambia('concepto')) {
    return c.json({ error: 'No hay nada que cambiar' }, 400);
  }
  if (cambia('estado') && !ESTADOS_MOVIMIENTO.includes(cambios.estado)) {
    return c.json({ error: 'El estado debe ser OK o PDT' }, 400);
  }
  if (cambia('monto') && !(typeof cambios.monto === 'number' && isFinite(cambios.monto) && cambios.monto >= 0)) {
    return c.json({ error: 'Monto inválido' }, 400);
  }
  const concepto = cambia('concepto') ? t(cambios.concepto) : null;
  if (cambia('concepto') && (!concepto || concepto.length > 120)) {
    return c.json({ error: 'El concepto no puede quedar vacío ni pasar de 120 letras' }, 400);
  }
  // El estado y el monto mueven plata: con «Plata por bolsillos» activa tienen
  // sus reglas. El concepto solo no, y sigue por el camino de siempre.
  if ((cambia('estado') || cambia('monto')) && (await B.activos(c))) {
    return B.loteEditar(c, ids, {
      estado: cambia('estado') ? cambios.estado : null, monto: cambia('monto') ? cambios.monto : null, concepto,
    }, b);
  }
  // COALESCE deja como estaba lo que no viene (un monto de 0 sí cuenta: no es NULL)
  const { results } = await c.env.DB.prepare(`
    UPDATE movimientos
    SET estado = COALESCE(?3, estado), monto = COALESCE(?4, monto), concepto = COALESCE(?5, concepto)
    WHERE usuario_id = ?1 AND id IN (SELECT value FROM json_each(?2))
    RETURNING id`)
    .bind(c.get('userId'), JSON.stringify(ids), cambia('estado') ? cambios.estado : null,
          cambia('monto') ? cambios.monto : null, concepto).all();
  return c.json({ cambiados: results.length });
});

// Para DESHACER una baja masiva, el navegador devuelve lo que se le entregó al
// borrar. No se le cree sin más: el servidor SELLA lo borrado (un HMAC con el
// secreto de sesión sobre la cuenta, la hora de vencimiento y el contenido) y
// al restaurar comprueba ese sello. Así solo puede volver exactamente lo que
// se borró, a la misma cuenta y por poco tiempo: nadie puede "restaurar" filas
// inventadas, ni ocupar los ids que otra cuenta acaba de dejar libres.
const VIGENCIA_DESHACER_MS = 10 * 60 * 1000;

// Lo borrado en una forma fija (mismo orden de filas y de campos), para que el
// sello no dependa de cómo lo reescriba el navegador al devolverlo.
// Los pagos y `recibido_el` son de «Plata por bolsillos»: sin esa funcionalidad
// van vacíos, pero viajan igual para que deshacer devuelva todo como estaba.
const formaFija = ({ movimientos, items, pagos }) => JSON.stringify([
  [...movimientos].sort((a, b) => a.id - b.id)
    .map((m) => [m.id, m.anio, m.mes, m.tipo, m.monto, m.concepto, m.estado, m.nota, m.recibido_el ?? null]),
  [...items].sort((a, b) => a.id - b.id)
    .map((p) => [p.id, p.movimiento_id, p.fecha, p.concepto, p.monto]),
  [...pagos].sort((a, b) => a.id - b.id)
    .map((p) => [p.id, p.movimiento_id, p.item_id ?? null, p.origen, p.origen_id, p.monto, p.fecha]),
]);
const selloDeBaja = (c, vence, borrado) =>
  hmac(secretoDe(c.env), `baja.${c.get('userId')}.${vence}.${formaFija(borrado)}`);

// Baja masiva. Devuelve lo que borró, movimientos y parciales, con su sello: es
// lo que permite deshacerla desde el aviso sin tener que guardar una papelera.
// Los dos borrados van en un mismo lote: o se hacen ambos o ninguno.
app.post('/api/movimientos/lote/eliminar', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const ids = idsDeLote(b?.ids);
  if (typeof ids === 'string') return c.json({ error: ids }, 400);
  const uid = c.get('userId');
  // Un ingreso con el que ya se pagó algo no se puede eliminar. Solo puede
  // pasar con «Plata por bolsillos» activa: sin ella no hay pagos.
  const impedido = await B.impedirBorrado(c, ids);
  if (impedido) return impedido;
  const lista = JSON.stringify(ids);
  const { r, rechazo } = await B.escribir(c, [
    B.borrarPagosDe(c.env.DB, uid, lista), // la plata de los gastos que se van vuelve a sus bolsillos
    c.env.DB.prepare(`
      DELETE FROM movimiento_items
      WHERE usuario_id = ?1 AND movimiento_id IN (SELECT value FROM json_each(?2))
      RETURNING id, movimiento_id, fecha, concepto, monto`).bind(uid, lista),
    c.env.DB.prepare(`
      DELETE FROM movimientos
      WHERE usuario_id = ?1 AND id IN (SELECT value FROM json_each(?2))
      RETURNING id, anio, mes, tipo, monto, concepto, estado, nota, recibido_el`).bind(uid, lista),
    B.afirmarBorrado(c.env.DB, uid, ids),
  ]);
  if (rechazo) return rechazo;
  const [pagos, items, movimientos] = r;
  const borrado = { movimientos: movimientos.results, items: items.results, pagos: pagos.results };
  const vence = Date.now() + VIGENCIA_DESHACER_MS;
  return c.json({
    eliminados: borrado.movimientos.length,
    ...borrado,
    deshacer: { vence, sello: await selloDeBaja(c, vence, borrado) },
  });
});

// Deshacer una baja masiva: vuelve a poner lo que devolvió /lote/eliminar, con
// sus mismos ids, para que los parciales sigan colgando de su gasto. Solo si el
// sello corresponde, no ha vencido y esos ids siguen libres.
app.post('/api/movimientos/lote/restaurar', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const esLista = (v) => Array.isArray(v) && v.every((x) => x && typeof x === 'object');
  // `pagos` puede faltar: una página abierta desde antes de que existieran no lo manda
  const borrado = { movimientos: b?.movimientos, items: b?.items, pagos: b?.pagos === undefined ? [] : b.pagos };
  const { vence, sello } = b?.deshacer || {};
  const noCorresponde = { error: 'No se puede restaurar: no corresponde a algo que se acabe de eliminar' };
  if (!esLista(borrado.movimientos) || !esLista(borrado.items) || !esLista(borrado.pagos) ||
      !borrado.movimientos.length || borrado.movimientos.length > TOPE_LOTE ||
      typeof vence !== 'number' || typeof sello !== 'string') {
    return c.json(noCorresponde, 400);
  }
  if (!igualesSeguro(sello, await selloDeBaja(c, vence, borrado))) return c.json(noCorresponde, 400);
  if (vence < Date.now()) return c.json({ error: 'Ya pasó el tiempo para deshacer' }, 410);

  const uid = c.get('userId');
  const jsonMovs = JSON.stringify(borrado.movimientos);
  const jsonItems = JSON.stringify(borrado.items);
  const ocupados = await c.env.DB.prepare(`
    SELECT
      (SELECT COUNT(*) FROM movimientos
        WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))) AS movs,
      (SELECT COUNT(*) FROM movimiento_items
        WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?2))) AS items,
      (SELECT COUNT(*) FROM pagos
        WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?3))) AS pagos`)
    .bind(jsonMovs, jsonItems, JSON.stringify(borrado.pagos)).first();
  if (ocupados.movs || ocupados.items || ocupados.pagos) return c.json({ error: 'Eso ya estaba restaurado' }, 409);

  const sentencias = [c.env.DB.prepare(`
    INSERT INTO movimientos (id, usuario_id, anio, mes, tipo, monto, concepto, estado, nota, recibido_el)
    SELECT json_extract(value, '$.id'), ?1, json_extract(value, '$.anio'), json_extract(value, '$.mes'),
           json_extract(value, '$.tipo'), json_extract(value, '$.monto'), json_extract(value, '$.concepto'),
           json_extract(value, '$.estado'), json_extract(value, '$.nota'), json_extract(value, '$.recibido_el')
    FROM json_each(?2)`).bind(uid, jsonMovs)];
  if (borrado.items.length) {
    sentencias.push(c.env.DB.prepare(`
      INSERT INTO movimiento_items (id, usuario_id, movimiento_id, fecha, concepto, monto)
      SELECT json_extract(value, '$.id'), ?1, json_extract(value, '$.movimiento_id'),
             json_extract(value, '$.fecha'), json_extract(value, '$.concepto'), json_extract(value, '$.monto')
      FROM json_each(?2)`).bind(uid, jsonItems));
  }
  // Los pagos vuelven con sus gastos, pero solo si la plata sigue en sus
  // bolsillos: si entretanto se usó en otra cosa, no se restaura nada.
  sentencias.push(...B.restaurarPagos(c.env.DB, uid, borrado.pagos, borrado.movimientos.map((m) => m.id)));
  const { rechazo } = await B.escribir(c, sentencias,
    'No se puede deshacer: la plata con la que estaban pagados ya se usó en otra cosa');
  if (rechazo) return rechazo;
  return c.json({ restaurados: borrado.movimientos.length, parciales: borrado.items.length });
});

app.put('/api/movimientos/:id', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const error = validarMovimiento(b);
  if (error) return c.json({ error }, 400);
  if (await B.activos(c)) return B.editar(c, parseInt(c.req.param('id'), 10), b);
  await c.env.DB.prepare(`
    UPDATE movimientos SET anio=?1, mes=?2, tipo=?3, monto=?4, concepto=?5, estado=?6, nota=?7
    WHERE id=?8 AND usuario_id=?9`)
    .bind(n(b.anio), n(b.mes), b.tipo, n(b.monto), t(b.concepto), b.estado, t(b.nota),
          parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

// Cambio rápido de estado desde la tabla del mes (un clic en el chip, en
// cualquiera de los dos sentidos). Va aparte del PUT general a propósito: solo
// toca la columna `estado`, así que un clic por error no puede cambiar monto,
// concepto ni mes, y tampoco pisa con datos viejos lo que se haya editado
// mientras tanto desde otro dispositivo.
app.put('/api/movimientos/:id/estado', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  if (!Number.isInteger(id)) return c.json({ error: 'Movimiento no encontrado' }, 404);
  const b = await c.req.json().catch(() => ({}));
  if (!ESTADOS_MOVIMIENTO.includes(b?.estado)) {
    return c.json({ error: 'Estado inválido: debe ser OK o PDT' }, 400);
  }
  // Con «Plata por bolsillos» activa, pasar a OK o volver a PDT mueve plata
  if (await B.activos(c)) return B.cambiarEstado(c, id, b);
  const r = await c.env.DB.prepare('UPDATE movimientos SET estado = ?1 WHERE id = ?2 AND usuario_id = ?3')
    .bind(b.estado, id, c.get('userId')).run();
  if (!r.meta || r.meta.changes === 0) return c.json({ error: 'Movimiento no encontrado' }, 404);
  return c.json({ ok: true });
});

app.delete('/api/movimientos/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  const uid = c.get('userId');
  if (await B.activos(c)) return B.eliminar(c, id);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM movimiento_items WHERE movimiento_id = ?1 AND usuario_id = ?2').bind(id, uid),
    c.env.DB.prepare('DELETE FROM movimientos WHERE id = ?1 AND usuario_id = ?2').bind(id, uid),
  ]);
  return c.json({ ok: true });
});

// -------------------------------------- gastos parciales (desglose de un gasto)
function validarParcial(b) {
  if (b.monto === undefined || b.monto === null || !isFinite(Number(b.monto)) || Number(b.monto) < 0) {
    return 'Monto inválido';
  }
  if (b.fecha && !/^\d{4}-\d{2}-\d{2}$/.test(b.fecha)) return 'Fecha inválida (AAAA-MM-DD)';
  return null;
}

app.get('/api/movimientos/:id/items', async (c) => {
  // Con «Plata por bolsillos» activa, cada abono trae de qué bolsillo salió
  const origen = (await B.activos(c)) ? ',' + SQL_ORIGEN_DEL_ABONO : '';
  const { results } = await c.env.DB.prepare(
    `SELECT i.*${origen} FROM movimiento_items i
     WHERE i.movimiento_id = ?1 AND i.usuario_id = ?2 ORDER BY i.fecha, i.id`)
    .bind(parseInt(c.req.param('id'), 10), c.get('userId')).all();
  return c.json(results);
});

app.post('/api/movimientos/:id/items', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const error = validarParcial(b);
  if (error) return c.json({ error }, 400);
  const uid = c.get('userId');
  const movId = parseInt(c.req.param('id'), 10);
  if (await B.activos(c)) return B.crearAbono(c, movId, b);
  // El movimiento debe ser del propio usuario
  const dueno = await c.env.DB.prepare('SELECT id FROM movimientos WHERE id = ?1 AND usuario_id = ?2')
    .bind(movId, uid).first();
  if (!dueno) return c.json({ error: 'Movimiento no encontrado' }, 404);
  const r = await c.env.DB.prepare(
    'INSERT INTO movimiento_items (usuario_id, movimiento_id, fecha, concepto, monto) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(uid, movId, t(b.fecha), t(b.concepto), n(b.monto)).run();
  return c.json({ id: r.meta.last_row_id }, 201);
});

app.put('/api/movimientos/items/:itemId', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const error = validarParcial(b);
  if (error) return c.json({ error }, 400);
  const itemId = parseInt(c.req.param('itemId'), 10);
  if (await B.activos(c)) {
    // null = un abono de antes de activar la funcionalidad: se edita como siempre
    const respuesta = await B.editarAbono(c, itemId, b);
    if (respuesta) return respuesta;
  }
  await c.env.DB.prepare(
    'UPDATE movimiento_items SET fecha=?1, concepto=?2, monto=?3 WHERE id=?4 AND usuario_id=?5')
    .bind(t(b.fecha), t(b.concepto), n(b.monto), itemId, c.get('userId')).run();
  return c.json({ ok: true });
});

app.delete('/api/movimientos/items/:itemId', async (c) => {
  const itemId = parseInt(c.req.param('itemId'), 10);
  if (await B.activos(c)) {
    const respuesta = await B.eliminarAbono(c, itemId);
    if (respuesta) return respuesta;
  }
  await c.env.DB.prepare('DELETE FROM movimiento_items WHERE id = ?1 AND usuario_id = ?2')
    .bind(itemId, c.get('userId')).run();
  return c.json({ ok: true });
});

// ============================================================ plata por bolsillos
// De dónde sale la plata de cada gasto (src/bolsillos.js). Estas rutas son las
// propias de la funcionalidad; las reglas sobre los movimientos se aplican en
// las rutas de movimientos de arriba.
app.get('/api/bolsillos', (c) => B.verEstado(c));
app.get('/api/bolsillos/pagos', (c) => B.verPagos(c));
app.get('/api/bolsillos/revision', (c) => B.verRevision(c));
app.get('/api/bolsillos/arranque', (c) => B.verArranque(c));
app.post('/api/bolsillos/activar', (c) => B.activar(c));
app.put('/api/pagos/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  if (!Number.isInteger(id)) return c.json({ error: 'Pago no encontrado' }, 404);
  return B.moverPago(c, id, await c.req.json().catch(() => ({})));
});

// ============================================================ deudas
app.get('/api/deudas', async (c) => {
  const uid = c.get('userId');
  const anio = c.req.query('anio');
  const stmt = anio
    ? c.env.DB.prepare('SELECT * FROM deudas WHERE usuario_id = ?1 AND anio = ?2 ORDER BY saldo DESC').bind(uid, parseInt(anio, 10))
    : c.env.DB.prepare('SELECT * FROM deudas WHERE usuario_id = ?1 ORDER BY anio DESC, saldo DESC').bind(uid);
  const { results } = await stmt.all();
  return c.json(results);
});

function validarDeuda(b) {
  if (!t(b.acreedor)) return 'El acreedor es obligatorio';
  if (n(b.monto_total) < 0 || n(b.saldo) < 0) return 'Los montos no pueden ser negativos';
  if (n(b.anio) < 2000 || n(b.anio) > 2100) return 'Año inválido';
  return null;
}

app.post('/api/deudas', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const error = validarDeuda(b);
  if (error) return c.json({ error }, 400);
  const r = await c.env.DB.prepare(`
    INSERT INTO deudas (usuario_id, anio, acreedor, monto_total, saldo, estado, nota)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`)
    .bind(c.get('userId'), n(b.anio), t(b.acreedor), n(b.monto_total), n(b.saldo), t(b.estado) || 'PDT', t(b.nota)).run();
  return c.json({ id: r.meta.last_row_id }, 201);
});

app.put('/api/deudas/:id', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const error = validarDeuda(b);
  if (error) return c.json({ error }, 400);
  await c.env.DB.prepare(`
    UPDATE deudas SET anio=?1, acreedor=?2, monto_total=?3, saldo=?4, estado=?5, nota=?6
    WHERE id=?7 AND usuario_id=?8`)
    .bind(n(b.anio), t(b.acreedor), n(b.monto_total), n(b.saldo), t(b.estado) || 'PDT', t(b.nota),
          parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

app.delete('/api/deudas/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM deudas WHERE id = ?1 AND usuario_id = ?2')
    .bind(parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

// ============================================================ mensajería
// Fábrica de guardias: cada funcionalidad opcional protege sus rutas con
// guardiaModulo('<id>'). Así agregar una nueva no obliga a copiar el bloque.
const guardiaModulo = (id) => async (c, next) => {
  if (!(await tieneModulo(c, id))) {
    const m = MODULOS[id];
    return c.json({ error: `Activa la funcionalidad ${m ? m.nombre : id} primero (botón ➕)` }, 403);
  }
  return next();
};

// Toda la funcionalidad (calendario y arqueo) exige el módulo activo
const guardiaMensajeria = guardiaModulo('mensajeria');
app.use('/api/mensajeria', guardiaMensajeria);
app.use('/api/mensajeria/*', guardiaMensajeria);
app.use('/api/franjas', guardiaMensajeria);
app.use('/api/franjas/*', guardiaMensajeria);

const TIPOS_MENS = ['ingreso', 'moto', 'otros'];

function validarItem(b) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.fecha || '')) return 'Fecha inválida (formato AAAA-MM-DD)';
  if (!TIPOS_MENS.includes(b.tipo)) return 'Tipo inválido (ingreso, moto u otros)';
  if (typeof n(b.monto) !== 'number' || n(b.monto) < 0) return 'Monto inválido';
  return null;
}

app.get('/api/mensajeria', async (c) => {
  const uid = c.get('userId');
  const anio = c.req.query('anio');
  const mes = c.req.query('mes');
  let stmt;
  if (anio && mes) {
    stmt = c.env.DB.prepare(
      `SELECT * FROM mensajeria_items WHERE usuario_id = ?1 AND strftime('%Y', fecha) = ?2 AND
       CAST(strftime('%m', fecha) AS INTEGER) = ?3 ORDER BY fecha, id`)
      .bind(uid, String(parseInt(anio, 10)), parseInt(mes, 10));
  } else if (anio) {
    stmt = c.env.DB.prepare(
      `SELECT * FROM mensajeria_items WHERE usuario_id = ?1 AND strftime('%Y', fecha) = ?2 ORDER BY fecha, id`)
      .bind(uid, String(parseInt(anio, 10)));
  } else {
    stmt = c.env.DB.prepare('SELECT * FROM mensajeria_items WHERE usuario_id = ?1 ORDER BY fecha DESC, id LIMIT 1000').bind(uid);
  }
  const { results } = await stmt.all();
  return c.json(results);
});

app.post('/api/mensajeria/items', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const error = validarItem(b);
  if (error) return c.json({ error }, 400);
  const r = await c.env.DB.prepare(
    'INSERT INTO mensajeria_items (usuario_id, fecha, tipo, monto, concepto) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(c.get('userId'), b.fecha, b.tipo, n(b.monto), t(b.concepto)).run();
  return c.json({ id: r.meta.last_row_id }, 201);
});

app.put('/api/mensajeria/items/:id', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const error = validarItem(b);
  if (error) return c.json({ error }, 400);
  await c.env.DB.prepare(
    'UPDATE mensajeria_items SET fecha=?1, tipo=?2, monto=?3, concepto=?4 WHERE id=?5 AND usuario_id=?6')
    .bind(b.fecha, b.tipo, n(b.monto), t(b.concepto), parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

app.delete('/api/mensajeria/items/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM mensajeria_items WHERE id = ?1 AND usuario_id = ?2')
    .bind(parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

// ============================================================ plan alimenticio
app.use('/api/alimentacion', guardiaModulo('alimentacion'));
app.use('/api/alimentacion/*', guardiaModulo('alimentacion'));

// Estimación por franja y semáforo. Vive AQUÍ y no en la base para que el
// servidor y el navegador pinten exactamente el mismo número: una sola fuente
// de verdad. Se manda al cliente dentro de /api/alimentacion/hoy.
// No es una tabla nutricional: es un orden de magnitud para no exigir que el
// usuario sepa las calorías de nada.
const ESTIMACION = {
  desayuno: { liviano: 250, normal: 400, pesado: 600 },
  almuerzo: { liviano: 450, normal: 700, pesado: 1000 },
  cena: { liviano: 300, normal: 500, pesado: 750 },
  algo: { liviano: 100, normal: 200, pesado: 350 },
};
const PESOS_PLATO = ['liviano', 'normal', 'pesado'];
const PORCIONES = [0.5, 1, 1.5, 2];

// Los 12 platos que se copian a la biblioteca al activar la funcionalidad.
// El catálogo largo para sugerencias vive en public/comidas-co.js; aquí solo
// va lo mínimo para que el primer día ya haya botones en cada franja.
const SEMILLA_COMIDAS = [
  { nombre: 'Arepa con huevo', franja: 'desayuno', peso: 'normal', kcal: 350 },
  { nombre: 'Huevos pericos', franja: 'desayuno', peso: 'normal', kcal: 300 },
  { nombre: 'Caldo de costilla', franja: 'desayuno', peso: 'normal', kcal: 350 },
  { nombre: 'Corrientazo', franja: 'almuerzo', peso: 'normal', kcal: 700 },
  { nombre: 'Arroz con pollo', franja: 'almuerzo', peso: 'normal', kcal: 700 },
  { nombre: 'Sancocho', franja: 'almuerzo', peso: 'normal', kcal: 600 },
  { nombre: 'Bandeja paisa', franja: 'almuerzo', peso: 'pesado', kcal: 1200 },
  { nombre: 'Sopa', franja: 'cena', peso: 'liviano', kcal: 300 },
  { nombre: 'Sándwich', franja: 'cena', peso: 'normal', kcal: 450 },
  { nombre: 'Tinto', franja: 'algo', peso: 'liviano', kcal: 20 },
  { nombre: 'Agua de panela', franja: 'algo', peso: 'liviano', kcal: 120 },
  { nombre: 'Empanada', franja: 'algo', peso: 'normal', kcal: 250 },
];

// "corrientazo  " y "Corrientázo" son el mismo plato. La normalización se hace
// SIEMPRE aquí, nunca en el cliente: el índice único depende de ella.
const normalizarNombre = (s) => sinAcentos(String(s || '')).replace(/\s+/g, ' ').trim();

const estimarKcal = (franja, peso) =>
  (ESTIMACION[franja] || ESTIMACION.almuerzo)[peso] || ESTIMACION.almuerzo.normal;

// El "día de comida" corre 4 horas detrás del reloj: quien cena a las 11 de la
// noche y lo anota a la 1 de la mañana lo está anotando del día anterior.
function diaComida() {
  const d = new Date(Date.now() - (5 + 4) * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

// Qué se está comiendo a esta hora (hora de Colombia)
function franjaDeLaHora() {
  const h = new Date(Date.now() - 5 * 3600 * 1000).getUTCHours();
  if (h >= 4 && h <= 10) return 'desayuno';
  if (h >= 11 && h <= 15) return 'almuerzo';
  if (h >= 18 && h <= 23) return 'cena';
  return 'algo';
}

const esFecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

async function sembrarPlatos(c) {
  const uid = c.get('userId');
  const ya = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM alim_platos WHERE usuario_id = ?1').bind(uid).first();
  if (ya && ya.n > 0) return; // ya tiene biblioteca: no se le encima nada
  const ahora = new Date().toISOString();
  await c.env.DB.batch(SEMILLA_COMIDAS.map((p) => c.env.DB.prepare(
    `INSERT INTO alim_platos (usuario_id, nombre, nombre_norm, franja, peso, kcal, creado)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (usuario_id, nombre_norm) DO NOTHING`)
    .bind(uid, p.nombre, normalizarNombre(p.nombre), p.franja, p.peso, p.kcal, ahora)));
}

// Los 6 botones de cada franja: lo más comido en los ÚLTIMOS 30 DÍAS, no de
// toda la vida (si no, lo que comió en enero le tapa lo que come hoy).
async function favoritosDe(c, franja, desde) {
  const { results } = await c.env.DB.prepare(`
    SELECT p.id, p.nombre, p.peso, p.kcal, p.fijado,
           COUNT(r.id) AS usos, MAX(r.fecha) AS ultimo
      FROM alim_platos p
      LEFT JOIN alim_registros r
        ON r.usuario_id = p.usuario_id AND r.plato_id = p.id
       AND r.franja = ?2 AND r.fecha >= ?3
     WHERE p.usuario_id = ?1 AND p.archivado = 0
       AND (p.franja = ?2 OR p.franja IS NULL)
     GROUP BY p.id
     ORDER BY p.fijado DESC, usos DESC, ultimo DESC, p.nombre
     LIMIT 6`).bind(c.get('userId'), franja, desde).all();
  return results;
}

app.get('/api/alimentacion/hoy', async (c) => {
  const uid = c.get('userId');
  const q = c.req.query();
  const fecha = esFecha(q.fecha) ? q.fecha : diaComida();
  const hace30 = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);

  const [regs, ajustes] = await Promise.all([
    c.env.DB.prepare(
      'SELECT * FROM alim_registros WHERE usuario_id = ?1 AND fecha = ?2 ORDER BY franja, id')
      .bind(uid, fecha).all(),
    c.env.DB.prepare('SELECT clave, valor FROM ajustes WHERE usuario_id = ?1').bind(uid).all(),
  ]);

  const conf = {};
  for (const r of ajustes.results) conf[r.clave] = r.valor;
  const franjas = (conf.alim_franjas || FRANJAS.join(',')).split(',');

  const favoritos = {};
  for (const f of franjas) favoritos[f] = await favoritosDe(c, f, hace30);

  // Qué proponer en la tira de un toque: lo más comido en esta franja, y si no
  // hay nada todavía, lo de ayer.
  const franjaAhora = franjaDeLaHora();
  const yaAnotada = regs.results.some((r) => r.franja === franjaAhora);
  const sugerido = (favoritos[franjaAhora] || []).find((p) => p.usos > 0)
    || (favoritos[franjaAhora] || [])[0] || null;

  return c.json({
    fecha,
    hoyReal: ahoraBogota().fecha,   // para avisar cuando no coinciden (madrugada)
    franjaAhora,
    franjas,
    registros: regs.results,
    favoritos,
    sugerido: yaAnotada ? null : sugerido,
    meta: conf.alim_meta_kcal ? +conf.alim_meta_kcal : null,
    modo: conf.alim_modo || 'kcal',
    estimacion: ESTIMACION,
  });
});

app.post('/api/alimentacion/registros', async (c) => {
  const uid = c.get('userId');
  const b = await c.req.json().catch(() => ({}));
  const fecha = esFecha(b.fecha) ? b.fecha : diaComida();
  const franja = FRANJAS.includes(b.franja) ? b.franja : franjaDeLaHora();
  const porcion = PORCIONES.includes(+b.porcion) ? +b.porcion : 1;

  // El plato: o viene por id de la biblioteca, o por nombre (y se crea/reutiliza)
  let plato = null;
  if (b.plato_id) {
    plato = await c.env.DB.prepare(
      'SELECT * FROM alim_platos WHERE id = ?1 AND usuario_id = ?2')
      .bind(parseInt(b.plato_id, 10), uid).first();
    if (!plato) return c.json({ error: 'Ese plato no existe' }, 404);
  } else {
    const nombre = t(b.nombre);
    if (!nombre) return c.json({ error: 'Falta el nombre de lo que comiste' }, 400);
    const norm = normalizarNombre(nombre);
    const peso = PESOS_PLATO.includes(b.peso) ? b.peso : 'normal';
    const kcal = b.kcal === '' || b.kcal == null ? null : Math.round(n(b.kcal));
    await c.env.DB.prepare(
      `INSERT INTO alim_platos (usuario_id, nombre, nombre_norm, franja, peso, kcal, creado)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (usuario_id, nombre_norm) DO NOTHING`)
      .bind(uid, nombre.slice(0, 60), norm, franja, peso, kcal, new Date().toISOString()).run();
    plato = await c.env.DB.prepare(
      'SELECT * FROM alim_platos WHERE usuario_id = ?1 AND nombre_norm = ?2').bind(uid, norm).first();
  }

  // El servidor resuelve las calorías; el cliente nunca las calcula
  const estimado = plato.kcal == null ? 1 : 0;
  const base = plato.kcal == null ? estimarKcal(franja, plato.peso) : plato.kcal;
  const kcal = Math.round(base * porcion);
  const clave = t(b.clave);

  const r = await c.env.DB.prepare(
    `INSERT INTO alim_registros
       (usuario_id, fecha, franja, plato_id, nombre, peso, porcion, kcal, estimado, origen, clave, creado)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
     ON CONFLICT (usuario_id, clave) DO NOTHING`)
    .bind(uid, fecha, franja, plato.id, plato.nombre, plato.peso, porcion, kcal,
      estimado, t(b.origen) || 'app', clave, new Date().toISOString()).run();

  // Si el ON CONFLICT lo frenó, era un reintento: se devuelve el que ya existía
  const fila = r.meta && r.meta.changes
    ? await c.env.DB.prepare('SELECT * FROM alim_registros WHERE id = ?1')
      .bind(r.meta.last_row_id).first()
    : await c.env.DB.prepare(
      'SELECT * FROM alim_registros WHERE usuario_id = ?1 AND clave = ?2').bind(uid, clave).first();
  return c.json(fila || { ok: true });
});

app.put('/api/alimentacion/registros/:id', async (c) => {
  const uid = c.get('userId');
  const id = parseInt(c.req.param('id'), 10);
  const b = await c.req.json().catch(() => ({}));
  const actual = await c.env.DB.prepare(
    'SELECT * FROM alim_registros WHERE id = ?1 AND usuario_id = ?2').bind(id, uid).first();
  if (!actual) return c.json({ error: 'Registro no encontrado' }, 404);

  const porcion = PORCIONES.includes(+b.porcion) ? +b.porcion : actual.porcion;
  const franja = FRANJAS.includes(b.franja) ? b.franja : actual.franja;
  // Las kcal se recalculan desde la base congelada, para que cambiar la porción
  // no arrastre el redondeo anterior.
  const unidad = actual.porcion ? actual.kcal / actual.porcion : actual.kcal;
  const kcal = Math.round(unidad * porcion);
  await c.env.DB.prepare(
    'UPDATE alim_registros SET porcion = ?1, franja = ?2, kcal = ?3 WHERE id = ?4 AND usuario_id = ?5')
    .bind(porcion, franja, kcal, id, uid).run();
  return c.json({ ...actual, porcion, franja, kcal });
});

app.delete('/api/alimentacion/registros/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM alim_registros WHERE id = ?1 AND usuario_id = ?2')
    .bind(parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

// "Lo mismo de ayer": copia un día entero de un golpe
app.post('/api/alimentacion/copiar-dia', async (c) => {
  const uid = c.get('userId');
  const b = await c.req.json().catch(() => ({}));
  const a = esFecha(b.a) ? b.a : diaComida();
  const desde = esFecha(b.desde) ? b.desde
    : new Date(new Date(a + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  // Copiar un día sobre sí mismo duplicaría todo lo del día. Nunca es lo que
  // alguien quiere, y sin esta guarda un desfase de zona horaria lo provoca.
  if (desde === a) return c.json({ error: 'No se puede copiar un día sobre sí mismo' }, 400);

  const { results } = await c.env.DB.prepare(
    'SELECT * FROM alim_registros WHERE usuario_id = ?1 AND fecha = ?2').bind(uid, desde).all();
  if (!results.length) return c.json({ error: `No hay nada anotado el ${desde}` }, 400);

  const ahora = new Date().toISOString();
  await c.env.DB.batch(results.map((r) => c.env.DB.prepare(
    `INSERT INTO alim_registros
       (usuario_id, fecha, franja, plato_id, nombre, peso, porcion, kcal, estimado, origen, creado)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'app', ?10)`)
    .bind(uid, a, r.franja, r.plato_id, r.nombre, r.peso, r.porcion, r.kcal, r.estimado, ahora)));
  return c.json({ ok: true, copiados: results.length, desde });
});

app.get('/api/alimentacion/platos', async (c) => {
  const hace30 = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const { results } = await c.env.DB.prepare(`
    SELECT p.*, COUNT(r.id) AS usos, MAX(r.fecha) AS ultimo
      FROM alim_platos p
      LEFT JOIN alim_registros r
        ON r.usuario_id = p.usuario_id AND r.plato_id = p.id AND r.fecha >= ?2
     WHERE p.usuario_id = ?1
     GROUP BY p.id
     ORDER BY p.archivado, usos DESC, ultimo DESC, p.nombre`)
    .bind(c.get('userId'), hace30).all();
  return c.json(results);
});

function validarPlato(b) {
  if (!t(b.nombre)) return 'El plato necesita un nombre';
  if (b.peso && !PESOS_PLATO.includes(b.peso)) return 'Semáforo inválido';
  if (b.franja && !FRANJAS.includes(b.franja)) return 'Franja inválida';
  if (b.kcal !== '' && b.kcal != null && !(n(b.kcal) >= 0 && n(b.kcal) <= 5000)) {
    return 'Las calorías deben estar entre 0 y 5000';
  }
  return null;
}

app.post('/api/alimentacion/platos', async (c) => {
  const uid = c.get('userId');
  const b = await c.req.json().catch(() => ({}));
  const error = validarPlato(b);
  if (error) return c.json({ error }, 400);
  const nombre = t(b.nombre).slice(0, 60);
  const norm = normalizarNombre(nombre);
  const kcal = b.kcal === '' || b.kcal == null ? null : Math.round(n(b.kcal));
  await c.env.DB.prepare(
    `INSERT INTO alim_platos (usuario_id, nombre, nombre_norm, franja, peso, kcal, creado)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (usuario_id, nombre_norm) DO UPDATE
       SET nombre = ?2, franja = ?4, peso = ?5, kcal = ?6, archivado = 0`)
    .bind(uid, nombre, norm, b.franja || null, b.peso || 'normal', kcal, new Date().toISOString()).run();
  const fila = await c.env.DB.prepare(
    'SELECT * FROM alim_platos WHERE usuario_id = ?1 AND nombre_norm = ?2').bind(uid, norm).first();
  return c.json(fila);
});

app.put('/api/alimentacion/platos/:id', async (c) => {
  const uid = c.get('userId');
  const id = parseInt(c.req.param('id'), 10);
  const b = await c.req.json().catch(() => ({}));
  const actual = await c.env.DB.prepare(
    'SELECT * FROM alim_platos WHERE id = ?1 AND usuario_id = ?2').bind(id, uid).first();
  if (!actual) return c.json({ error: 'Ese plato no existe' }, 404);
  const error = validarPlato({ nombre: b.nombre ?? actual.nombre, peso: b.peso, franja: b.franja, kcal: b.kcal });
  if (error) return c.json({ error }, 400);

  const nombre = (t(b.nombre) || actual.nombre).slice(0, 60);
  const kcal = b.kcal === '' ? null : (b.kcal == null ? actual.kcal : Math.round(n(b.kcal)));
  await c.env.DB.prepare(
    `UPDATE alim_platos SET nombre = ?1, nombre_norm = ?2, franja = ?3, peso = ?4,
       kcal = ?5, fijado = ?6, archivado = ?7 WHERE id = ?8 AND usuario_id = ?9`)
    .bind(nombre, normalizarNombre(nombre), b.franja ?? actual.franja,
      b.peso ?? actual.peso, kcal,
      b.fijado == null ? actual.fijado : (b.fijado ? 1 : 0),
      b.archivado == null ? actual.archivado : (b.archivado ? 1 : 0), id, uid).run();
  return c.json(await c.env.DB.prepare('SELECT * FROM alim_platos WHERE id = ?1').bind(id).first());
});

// Archivar, no borrar: el historial no debe cambiar por limpiar la biblioteca
app.delete('/api/alimentacion/platos/:id', async (c) => {
  await c.env.DB.prepare(
    'UPDATE alim_platos SET archivado = 1 WHERE id = ?1 AND usuario_id = ?2')
    .bind(parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

// ============================================================ ajustes del usuario
// Además de la lista blanca de claves, cada ajuste dice qué valores acepta: son
// datos que alimentan cálculos, así que guardar cualquier texto los rompería.
const MODOS_TRABAJO = ['todos', 'semana', 'finde'];
const FRANJAS = ['desayuno', 'almuerzo', 'cena', 'algo'];
const AJUSTES_PERMITIDOS = {
  gasolina_dia: (v) => (Number.isFinite(+v) && +v >= 0 ? String(+v) : null),
  factor_finde: (v) => (Number.isFinite(+v) && +v >= 1 && +v <= 10 ? String(+v) : null),
  modo_trabajo: (v) => (MODOS_TRABAJO.includes(v) ? v : null),
  // Meta diaria de calorías. Se puede dejar VACÍA: la app funciona igual con el
  // semáforo. El rango es cordura del dato, no una recomendación de salud.
  alim_meta_kcal: (v) => (v === '' || v === null
    ? '' : (Number.isInteger(+v) && +v >= 800 && +v <= 6000 ? String(+v) : null)),
  // Qué tiempos de comida usa. Quien nunca cena en casa no tiene por qué ver
  // una franja vacía todos los días.
  alim_franjas: (v) => {
    const lista = String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!lista.length || lista.some((x) => !FRANJAS.includes(x))) return null;
    return FRANJAS.filter((f) => lista.includes(f)).join(',');
  },
  alim_modo: (v) => (['semaforo', 'kcal'].includes(v) ? v : null),
};

app.get('/api/ajustes', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT clave, valor FROM ajustes WHERE usuario_id = ?1').bind(c.get('userId')).all();
  const out = {};
  for (const r of results) out[r.clave] = r.valor;
  return c.json(out);
});

app.put('/api/ajustes', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const ops = [];
  for (const [clave, validar] of Object.entries(AJUSTES_PERMITIDOS)) {
    if (!(clave in b)) continue;
    const valor = validar(b[clave]);
    if (valor === null) return c.json({ error: `Valor no válido para ${clave}` }, 400);
    ops.push(c.env.DB.prepare(
      'INSERT INTO ajustes (usuario_id, clave, valor) VALUES (?1, ?2, ?3) ' +
      'ON CONFLICT (usuario_id, clave) DO UPDATE SET valor = ?3')
      .bind(c.get('userId'), clave, valor));
  }
  if (ops.length) await c.env.DB.batch(ops);
  return c.json({ ok: true });
});

// ============================================================ arqueo (franjas)
app.get('/api/franjas', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM franjas WHERE usuario_id = ?1 ORDER BY id')
    .bind(c.get('userId')).all();
  return c.json(results);
});

app.post('/api/franjas', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  if (!t(b.nombre)) return c.json({ error: 'El nombre de la franja es obligatorio' }, 400);
  const r = await c.env.DB.prepare('INSERT INTO franjas (usuario_id, nombre, monto) VALUES (?1, ?2, ?3)')
    .bind(c.get('userId'), t(b.nombre), n(b.monto)).run();
  return c.json({ id: r.meta.last_row_id }, 201);
});

app.put('/api/franjas/:id', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  if (!t(b.nombre)) return c.json({ error: 'El nombre de la franja es obligatorio' }, 400);
  await c.env.DB.prepare('UPDATE franjas SET nombre=?1, monto=?2 WHERE id=?3 AND usuario_id=?4')
    .bind(t(b.nombre), n(b.monto), parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

app.delete('/api/franjas/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM franjas WHERE id = ?1 AND usuario_id = ?2')
    .bind(parseInt(c.req.param('id'), 10), c.get('userId')).run();
  return c.json({ ok: true });
});

// ============================================================ fecha y texto
// Utilidades que comparten la sesión y el plan alimenticio.

// Fecha/mes actuales en hora de Colombia (UTC-5, sin horario de verano)
function ahoraBogota() {
  const d = new Date(Date.now() - 5 * 3600 * 1000);
  return { fecha: d.toISOString().slice(0, 10), anio: d.getUTCFullYear(), mes: d.getUTCMonth() + 1 };
}

const RANGO_DIACRITICOS = new RegExp('[\\u0300-\\u036f]', 'g');
const sinAcentos = (s) => s.normalize('NFD').replace(RANGO_DIACRITICOS, '').toLowerCase();

app.all('/api/*', (c) => c.json({ error: 'Ruta no encontrada' }, 404));

export default app;
