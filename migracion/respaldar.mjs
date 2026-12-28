// Respalda la base de datos a un archivo con FECHA en el nombre.
//
// Antes los scripts de respaldo escribían siempre en el mismo archivo
// (respaldo_nube.sql), así que cada respaldo pisaba al anterior: en la práctica
// solo existía una copia, la última. Ahora cada uno queda guardado aparte.
//
//   npm run respaldo:nube    -> base de PRODUCCIÓN
//   npm run respaldo:local   -> base local de pruebas
//
// Los archivos quedan en migracion/respaldo_AAAA-MM-DD_HHMM.sql y están
// ignorados por git a propósito: llevan datos reales de la familia.

import { execSync } from 'node:child_process';
import { statSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const CARPETA = 'migracion';
const BASE = 'gastos-db';
const remoto = !process.argv.includes('--local');

const ahora = new Date();
const p = (n) => String(n).padStart(2, '0');
const sello = `${ahora.getFullYear()}-${p(ahora.getMonth() + 1)}-${p(ahora.getDate())}` +
  `_${p(ahora.getHours())}${p(ahora.getMinutes())}`;
const nombre = remoto ? `respaldo_${sello}.sql` : `respaldo_local_${sello}.sql`;
const ruta = join(CARPETA, nombre);

console.log(`\n  Respaldando la base ${remoto ? 'de PRODUCCIÓN' : 'LOCAL'} a ${ruta} ...`);
if (remoto) console.log('  (la base queda unos segundos sin atender consultas)\n');

try {
  execSync(`npx wrangler d1 export ${BASE} ${remoto ? '--remote' : '--local'} --output="${ruta}"`,
    { stdio: 'inherit' });
} catch {
  console.error('\n  El respaldo FALLÓ. No se generó ningún archivo utilizable.\n');
  process.exit(1);
}

// Comprobar que el archivo sirve de verdad: que exista, pese algo y tenga tablas
// y filas dentro. Un respaldo vacío es peor que no tener respaldo, porque da una
// sensación de seguridad falsa.
let contenido;
try {
  const info = statSync(ruta);
  if (info.size < 1024) throw new Error(`solo pesa ${info.size} bytes`);
  contenido = readFileSync(ruta, 'utf8');
} catch (e) {
  console.error(`\n  El archivo generado no sirve: ${e.message}\n`);
  process.exit(1);
}

const tablas = (contenido.match(/CREATE TABLE/g) || []).length;
const filas = (contenido.match(/INSERT INTO/g) || []).length;
const mb = (Buffer.byteLength(contenido) / 1048576).toFixed(2);

console.log(`\n  Respaldo verificado: ${tablas} tablas, ${filas} filas, ${mb} MB`);
if (tablas === 0 || filas === 0) {
  console.error('  OJO: no contiene tablas o no contiene datos. Revísalo antes de confiar en él.\n');
  process.exit(1);
}

const previos = readdirSync(CARPETA).filter((f) => /^respaldo_.*\.sql$/.test(f));
console.log(`  Tienes ${previos.length} respaldo(s) guardado(s) en ${CARPETA}/`);
console.log('\n  RECUERDA: estos archivos viven solo en este computador y no van a');
console.log('  GitHub (llevan datos reales). Copia alguno de vez en cuando a una');
console.log('  memoria USB o a la nube, o si se daña el disco se pierden todos.\n');
