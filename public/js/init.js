'use strict';
/* global activarTogglesPassword, activarBotonTema, activarCamposDinero, iniciar */
// Parte de Mis Gastos. Se carga junto con los demás js/*.js
// (scripts clásicos que comparten el ámbito global; el orden importa).

// ------------------------------------------------------------- inicio
activarBotonTema();
activarTogglesPassword();
activarCamposDinero();
iniciar().catch(() => {});
