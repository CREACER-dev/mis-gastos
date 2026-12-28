'use strict';
// Semillero de platos colombianos. NO es una base de datos de calorías: son
// estimaciones de orden de magnitud para que el primer día no haya pantalla
// vacía y para sugerir un valor cuando escribes un plato nuevo con un nombre
// parecido. Todo se puede corregir desde "Mis platos".
//
// Vive aquí, como archivo servido desde el propio dominio, por la misma razón
// que public/festivos.js: la política de seguridad de la app bloquea llamadas
// a servicios externos, y no existe una base de comida colombiana buena y
// gratis que se pueda consultar.
//
// peso: 'liviano' | 'normal' | 'pesado'  → es el semáforo, el único campo
// obligatorio de un plato. kcal es opcional; si falta se estima por franja+peso.

/* exported COMIDAS_CO, COMIDAS_SEMILLA */

const COMIDAS_CO = [
  // ---- desayuno
  { nombre: 'Arepa con huevo', franja: 'desayuno', peso: 'normal', kcal: 350 },
  { nombre: 'Huevos pericos', franja: 'desayuno', peso: 'normal', kcal: 300 },
  { nombre: 'Caldo de costilla', franja: 'desayuno', peso: 'normal', kcal: 350 },
  { nombre: 'Changua', franja: 'desayuno', peso: 'liviano', kcal: 250 },
  { nombre: 'Calentado', franja: 'desayuno', peso: 'pesado', kcal: 600 },
  { nombre: 'Tamal', franja: 'desayuno', peso: 'pesado', kcal: 650 },
  { nombre: 'Pan con queso', franja: 'desayuno', peso: 'liviano', kcal: 250 },
  { nombre: 'Arepa con queso', franja: 'desayuno', peso: 'normal', kcal: 300 },

  // ---- almuerzo
  { nombre: 'Corrientazo', franja: 'almuerzo', peso: 'normal', kcal: 700 },
  { nombre: 'Bandeja paisa', franja: 'almuerzo', peso: 'pesado', kcal: 1200 },
  { nombre: 'Arroz con pollo', franja: 'almuerzo', peso: 'normal', kcal: 700 },
  { nombre: 'Sancocho', franja: 'almuerzo', peso: 'normal', kcal: 600 },
  { nombre: 'Ajiaco', franja: 'almuerzo', peso: 'normal', kcal: 550 },
  { nombre: 'Sudado de pollo', franja: 'almuerzo', peso: 'normal', kcal: 650 },
  { nombre: 'Pechuga con ensalada', franja: 'almuerzo', peso: 'liviano', kcal: 450 },
  { nombre: 'Carne asada con papa', franja: 'almuerzo', peso: 'pesado', kcal: 900 },
  { nombre: 'Pescado frito con patacón', franja: 'almuerzo', peso: 'pesado', kcal: 900 },
  { nombre: 'Lentejas con arroz', franja: 'almuerzo', peso: 'normal', kcal: 600 },
  { nombre: 'Espaguetis', franja: 'almuerzo', peso: 'normal', kcal: 650 },
  { nombre: 'Menú del día', franja: 'almuerzo', peso: 'normal', kcal: 700 },

  // ---- cena
  { nombre: 'Sopa', franja: 'cena', peso: 'liviano', kcal: 300 },
  { nombre: 'Arepa con carne', franja: 'cena', peso: 'normal', kcal: 500 },
  { nombre: 'Sándwich', franja: 'cena', peso: 'normal', kcal: 450 },
  { nombre: 'Huevos con arepa', franja: 'cena', peso: 'normal', kcal: 400 },
  { nombre: 'Ensalada con pollo', franja: 'cena', peso: 'liviano', kcal: 350 },
  { nombre: 'Perro caliente', franja: 'cena', peso: 'pesado', kcal: 700 },
  { nombre: 'Hamburguesa', franja: 'cena', peso: 'pesado', kcal: 800 },
  { nombre: 'Pizza (porción)', franja: 'cena', peso: 'normal', kcal: 400 },

  // ---- algo / entre comidas
  { nombre: 'Tinto', franja: 'algo', peso: 'liviano', kcal: 20 },
  { nombre: 'Café con leche', franja: 'algo', peso: 'liviano', kcal: 120 },
  { nombre: 'Agua de panela', franja: 'algo', peso: 'liviano', kcal: 120 },
  { nombre: 'Empanada', franja: 'algo', peso: 'normal', kcal: 250 },
  { nombre: 'Buñuelo', franja: 'algo', peso: 'normal', kcal: 250 },
  { nombre: 'Pandebono', franja: 'algo', peso: 'normal', kcal: 250 },
  { nombre: 'Gaseosa', franja: 'algo', peso: 'normal', kcal: 200 },
  { nombre: 'Jugo natural', franja: 'algo', peso: 'liviano', kcal: 150 },
  { nombre: 'Banano', franja: 'algo', peso: 'liviano', kcal: 100 },
  { nombre: 'Galletas', franja: 'algo', peso: 'normal', kcal: 200 },
  { nombre: 'Papas de paquete', franja: 'algo', peso: 'normal', kcal: 250 },
  { nombre: 'Almojábana', franja: 'algo', peso: 'normal', kcal: 250 },
];

// Los 12 que se copian a tu biblioteca al activar la funcionalidad, para que el
// primer día ya tengas botones en cada franja en vez de una pantalla vacía.
// Se pueden archivar si no te sirven.
const COMIDAS_SEMILLA = [
  'Arepa con huevo', 'Huevos pericos', 'Caldo de costilla',
  'Corrientazo', 'Arroz con pollo', 'Sancocho', 'Bandeja paisa',
  'Sopa', 'Sándwich',
  'Tinto', 'Agua de panela', 'Empanada',
];
