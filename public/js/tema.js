'use strict';
// Parte de Mis Gastos. Este archivo se carga en el <head> (antes que los demás)
// para aplicar el tema ANTES de pintar la página y así evitar el parpadeo.

// Aplica el tema guardado. Si nunca elegiste, sigue el del sistema operativo.
(function aplicarTemaGuardado() {
  try {
    let t = localStorage.getItem('tema');
    if (t !== 'claro' && t !== 'oscuro') {
      t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro';
    }
    document.documentElement.setAttribute('data-theme', t === 'oscuro' ? 'dark' : 'light');
  } catch (e) { /* si el navegador bloquea el almacenamiento, queda el tema claro */ }
})();

// Devuelve 'oscuro' o 'claro' según lo que esté puesto ahora mismo.
function temaActual() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'oscuro' : 'claro';
}

// Pinta el ícono y el rótulo del botón según el tema activo.
function pintarBotonTema(btn) {
  const oscuro = temaActual() === 'oscuro';
  btn.textContent = oscuro ? '☀️' : '🌙';
  const rotulo = oscuro ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro';
  btn.title = rotulo;
  btn.setAttribute('aria-label', rotulo);
}

// Cambia claro <-> oscuro, lo recuerda en este navegador y actualiza el botón.
function alternarTema(btn) {
  const nuevo = temaActual() === 'oscuro' ? 'claro' : 'oscuro';
  document.documentElement.setAttribute('data-theme', nuevo === 'oscuro' ? 'dark' : 'light');
  try { localStorage.setItem('tema', nuevo); } catch (e) { /* sin memoria, pero cambia igual */ }
  pintarBotonTema(btn);
}

// Conecta el botón del header. Lo llama init.js cuando la página ya está lista.
function activarBotonTema() {
  const btn = document.getElementById('btn-tema');
  if (!btn) return;
  pintarBotonTema(btn);
  btn.addEventListener('click', () => alternarTema(btn));
}
