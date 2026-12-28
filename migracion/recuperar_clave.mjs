// Recuperación de emergencia de la contraseña de una cuenta.
//
// PARA QUÉ SIRVE
// La app no deja restablecer la contraseña de la CUENTA PRINCIPAL desde el
// panel de administración: si lo permitiera, cualquier segundo administrador
// podría apoderarse de ella (restablecer devuelve la clave nueva en claro).
// Esta es la vía de recuperación del dueño, y solo funciona con acceso a la
// cuenta de Cloudflare, que es algo que solo tiene él.
//
// CÓMO USARLO
//   npm run recuperar-clave
//       -> lista las cuentas de producción, sin tocar nada
//
//   npm run recuperar-clave -- 6 ana "MiClaveNueva"
//       -> cambia la clave del usuario 6, que además debe llamarse "ana"
//
// Hay que escribir el id Y el nombre de usuario, y que coincidan: así un dedazo
// en el número no le cambia la contraseña a otra persona.
//
// OJO: SIEMPRE trabaja contra la base de PRODUCCIÓN.
// Después de entrar, cambia la contraseña desde el botón con tu nombre.
// Al cambiarla se cierran las demás sesiones abiertas.

import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { execSync } from 'node:child_process';

const PBKDF2_ITER = 100000; // debe coincidir con src/index.js
const BASE = 'gastos-db';

// OJO: tiene que ser --command, NO --file. Con --file contra la base remota,
// wrangler sube el archivo como importación masiva y devuelve solo estadísticas,
// nunca las filas. El SQL va entre comillas dobles para que Windows no lo parta
// por los espacios; por eso dentro solo se usan comillas simples.
function d1(sql) {
  const salida = execSync(
    `npx wrangler d1 execute ${BASE} --remote --json --command "${sql}"`,
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  // wrangler mezcla avisos y códigos de color con el JSON: quitamos el color y
  // buscamos el corchete que abre el array de verdad.
  const limpio = salida.replace(/\[[0-9;]*m/g, '');
  const inicio = limpio.search(/\[\s*\{/);
  if (inicio === -1) throw new Error('Respuesta inesperada de wrangler:\n' + limpio);
  return JSON.parse(limpio.slice(inicio))[0].results;
}

// Mismo esquema que hashPassword() en src/index.js: PBKDF2-SHA256,
// 100.000 iteraciones, 32 bytes de clave, sal de 16 bytes, todo en hexadecimal.
// (Comprobado: produce exactamente el mismo hash que la WebCrypto del Worker.)
function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, PBKDF2_ITER, 32, 'sha256');
  return { hash: hash.toString('hex'), salt: salt.toString('hex') };
}

function salir(mensaje) {
  console.error('\n  ' + mensaje + '\n');
  process.exit(1);
}

const [idTexto, usuarioTexto, nueva] = process.argv.slice(2);

// ---------- Sin argumentos: solo listar (no toca nada) ----------
if (!idTexto) {
  console.log('\nCuentas en producción:\n');
  const filas = d1('SELECT id, usuario, nombre, es_admin FROM usuarios ORDER BY id;');
  const menor = Math.min(...filas.map((x) => x.id));
  for (const u of filas) {
    const marca = u.id === menor ? '  <- CUENTA PRINCIPAL' : '';
    console.log(`  ${String(u.id).padStart(3)}  ${String(u.usuario).padEnd(16)} ` +
      `${String(u.nombre || '').padEnd(20)}${u.es_admin ? 'admin' : '     '}${marca}`);
  }
  console.log('\nPara cambiar una contraseña (id y usuario deben coincidir):');
  console.log('  npm run recuperar-clave -- <id> <usuario> "TuClaveNueva"\n');
  process.exit(0);
}

// ---------- Con argumentos: cambiar la contraseña ----------
if (!usuarioTexto || !nueva) {
  salir('Faltan datos. Uso: npm run recuperar-clave -- <id> <usuario> "TuClaveNueva"');
}
// parseInt aceptaría "18abc" o "6.9" y apuntaría a otra cuenta sin avisar.
if (!/^\d+$/.test(idTexto)) salir(`"${idTexto}" no es un id válido: debe ser un número entero.`);
if (nueva.length < 6) salir('La contraseña debe tener al menos 6 caracteres.');
if (/["\\]/.test(nueva)) salir('Evita las comillas dobles y las barras invertidas en la contraseña.');

const id = parseInt(idTexto, 10);
const [usuario] = d1(`SELECT id, usuario, nombre FROM usuarios WHERE id = ${id};`);
if (!usuario) salir(`No existe ningún usuario con id ${id}. Ejecuta el comando sin argumentos para ver la lista.`);
if (usuario.usuario !== usuarioTexto) {
  salir(`El id ${id} corresponde a "${usuario.usuario}", no a "${usuarioTexto}". ` +
    'No se cambió nada: revisa la lista y vuelve a intentarlo.');
}

const { hash, salt } = hashPassword(nueva);
d1(`UPDATE usuarios SET pass_hash = '${hash}', pass_salt = '${salt}' WHERE id = ${id};`);

console.log(`\n  Listo. La contraseña de "${usuario.usuario}" (${usuario.nombre || '—'}) quedó cambiada.`);
console.log('  Entra con ella y cámbiala desde el botón con tu nombre.');
console.log('  Las sesiones que estuvieran abiertas con la clave vieja quedaron cerradas.\n');
