import js from '@eslint/js';
import globals from 'globals';

// El frontend son varios scripts clásicos (js/*.js) que comparten el ámbito
// global. Cada archivo declara al inicio, con /* global ... */, qué usa de sus
// hermanos; aquí solo van los globales del navegador y festivosDe (de festivos.js).
const globalsFront = { ...globals.browser, festivosDe: 'readonly' };

export default [
  { ignores: ['migracion/**', 'node_modules/**', '.wrangler/**'] },
  js.configs.recommended,
  {
    // Backend: Cloudflare Worker (módulo ES; no-unused-vars sí aplica bien)
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.worker, ...globals.serviceworker },
    },
  },
  {
    // Frontend: scripts clásicos que comparten ámbito global
    files: ['public/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: globalsFront,
    },
    rules: {
      // Con varios archivos compartiendo ámbito, la detección de "no usado" por
      // archivo da falsos positivos (se define aquí, se usa en otro). Se apaga
      // en el front; no-undef (que sí atrapa errores de tipeo) queda activo.
      'no-unused-vars': 'off',
    },
  },
];
