'use strict';
// Parte de Mis Gastos. Formatea los campos de dinero MIENTRAS se escribe:
// muestra "$" y los miles con punto (50000 -> $ 50.000) y, al guardar,
// entrega el número entero sin formato. Pesos colombianos, sin centavos.

// 50000 -> "50.000" ; 0 -> "0" (para pintar un valor ya guardado)
function formatoMiles(n) {
  const entero = Math.round(Number(n) || 0);
  return String(entero).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// Cualquier texto con formato -> número entero. "$ 50.000" -> 50000
function numeroDinero(v) {
  return Number(String(v == null ? '' : v).replace(/\D/g, '')) || 0;
}

// Reformatea el campo mientras se teclea, conservando la posición del cursor.
function formatearEnVivo(input) {
  const posCaret = input.selectionStart;
  const antes = input.value;
  const digitosIzquierda = antes.slice(0, posCaret).replace(/\D/g, '').length;
  const digitos = antes.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  const despues = digitos.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  if (despues === antes) return;
  input.value = despues;
  // Recolocar el cursor tras la misma cantidad de dígitos que tenía a su izquierda.
  let pos = 0;
  let contados = 0;
  while (pos < despues.length && contados < digitosIzquierda) {
    const c = despues.charCodeAt(pos);
    if (c >= 48 && c <= 57) contados++;
    pos++;
  }
  try { input.setSelectionRange(pos, pos); } catch (e) { /* algún navegador puede no permitirlo */ }
}

// Rellena un campo con un valor ya guardado, formateado (al editar un registro).
function ponerDinero(input, valor) {
  input.value = formatoMiles(valor);
}

// Activa el formateo en los campos marcados con data-dinero y les pone el "$".
// Es idempotente: se puede volver a llamar tras agregar campos nuevos al DOM.
function activarCamposDinero(raiz = document) {
  raiz.querySelectorAll('input[data-dinero]').forEach((inp) => {
    if (inp.dataset.dineroListo) return;
    inp.dataset.dineroListo = '1';
    inp.setAttribute('inputmode', 'numeric');
    inp.setAttribute('autocomplete', 'off');
    // El "$": si el campo está dentro de un <label> (los diálogos), lo envolvemos.
    // Casos con recuadro propio, como #meta-gasolina, ya traen su "$" en el HTML.
    const label = inp.closest('label');
    if (label && !inp.closest('.campo-dinero')) {
      const cont = document.createElement('span');
      cont.className = 'campo-dinero';
      inp.parentNode.insertBefore(cont, inp);
      const signo = document.createElement('span');
      signo.className = 'signo-peso';
      signo.textContent = '$';
      signo.setAttribute('aria-hidden', 'true');
      cont.appendChild(signo);
      cont.appendChild(inp);
    }
    inp.addEventListener('input', () => formatearEnVivo(inp));
  });
}
