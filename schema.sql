-- Esquema de la base de datos gastos-db (Cloudflare D1 / SQLite)

-- Usuarios: cada hermano tiene su cuenta; sus datos se aíslan por usuario_id.
-- Contraseñas guardadas con hash PBKDF2 + salt (nunca en texto plano).
CREATE TABLE IF NOT EXISTS usuarios (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario   TEXT NOT NULL UNIQUE,
  nombre    TEXT,
  pass_hash TEXT NOT NULL,
  pass_salt TEXT NOT NULL,
  creado    TEXT,
  es_admin  INTEGER NOT NULL DEFAULT 0,  -- 1 = administra las cuentas
  bloqueado INTEGER NOT NULL DEFAULT 0   -- 1 = sin acceso (reversible)
);

-- Funcionalidades opcionales activadas por cada usuario (catálogo en el código)
CREATE TABLE IF NOT EXISTS usuario_modulos (
  usuario_id INTEGER NOT NULL,
  modulo     TEXT NOT NULL,
  PRIMARY KEY (usuario_id, modulo)
);

-- Preferencias por usuario (gasolina diaria, factor de fin de semana, …)
CREATE TABLE IF NOT EXISTS ajustes (
  usuario_id INTEGER NOT NULL,
  clave      TEXT NOT NULL,
  valor      TEXT,
  PRIMARY KEY (usuario_id, clave)
);

-- ============================================================ PLAN ALIMENTICIO
-- Funcionalidad opcional: solo la ve quien la active desde el botón ➕.
-- Sin FOREIGN KEY, igual que el resto de este esquema. usuario_id NOT NULL y
-- filtrado en TODAS las consultas: cada quien en la casa ve solo lo suyo.

-- Tu biblioteca personal de platos. Crece sola: cada cosa que comes una vez
-- queda como un botón para la próxima. No hay catálogo global compartido; el
-- semillero de public/comidas-co.js se COPIA aquí, para que nunca existan
-- filas sin dueño ni consultas con "OR usuario_id IS NULL" — eso sería un
-- hueco en el aislamiento por usuario que sostiene toda la app.
CREATE TABLE IF NOT EXISTS alim_platos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id  INTEGER NOT NULL,
  nombre      TEXT    NOT NULL,           -- como lo escribió: "Corrientazo"
  nombre_norm TEXT    NOT NULL,           -- "corrientazo": minúsculas, sin
                                          -- tildes, espacios colapsados
  franja      TEXT,                       -- franja habitual (solo sugerencia)
  peso        TEXT    NOT NULL DEFAULT 'normal'
              CHECK (peso IN ('liviano','normal','pesado')),   -- el semáforo
  kcal        INTEGER,                    -- NULL = se estima por franja+peso
  fijado      INTEGER NOT NULL DEFAULT 0, -- 1 = siempre visible en su franja
  archivado   INTEGER NOT NULL DEFAULT 0, -- se oculta sin romper el historial
  creado      TEXT
);
-- El índice único va sobre el nombre NORMALIZADO. Ojo: el COLLATE NOCASE de
-- SQLite solo entiende ASCII, así que "Ñame"/"ñame" o "Sancocho"/"sancocho" se
-- le escapan en cuanto hay tildes o eñes. La normalización la hace el servidor.
CREATE UNIQUE INDEX IF NOT EXISTS idx_alim_platos_norm
  ON alim_platos (usuario_id, nombre_norm);
CREATE INDEX IF NOT EXISTS idx_alim_platos_franja
  ON alim_platos (usuario_id, archivado, franja);

-- Lo que comió de verdad. Una fila por plato comido.
-- nombre, peso y kcal van CONGELADOS (copiados al guardar) a propósito:
--   a) el mes es una suma plana sin cruces de tablas;
--   b) corregir hoy las kcal de un plato NO reescribe el historial en silencio;
--   c) archivar o renombrar un plato no rompe los días viejos.
CREATE TABLE IF NOT EXISTS alim_registros (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER NOT NULL,
  fecha      TEXT    NOT NULL,            -- AAAA-MM-DD en hora de Colombia
  franja     TEXT    NOT NULL
             CHECK (franja IN ('desayuno','almuerzo','cena','algo')),
  plato_id   INTEGER,                     -- referencia blanda; NULL si fue suelto
  nombre     TEXT    NOT NULL,            -- copia congelada del nombre
  peso       TEXT,                        -- semáforo congelado
  porcion    REAL    NOT NULL DEFAULT 1,  -- 0.5 | 1 | 1.5 | 2 — nunca gramos
  kcal       INTEGER,                     -- ya resueltas y multiplicadas
  estimado   INTEGER NOT NULL DEFAULT 0,  -- 1 = salieron de la tabla por
                                          -- franja+semáforo, se pinta con "~"
  origen     TEXT,                        -- 'app' | 'wa'
  clave      TEXT,                        -- huella que manda el cliente para
                                          -- que un reintento no duplique
  creado     TEXT
);
-- Sirve para el día, para el mes (filtrando por RANGO de fechas) y para el
-- ranking de favoritos de los últimos 30 días. Por eso NO hay tabla de
-- contadores: un contador se desincroniza al borrar o editar un registro, y a
-- volumen de una familia contar sobre la marcha es gratis.
CREATE INDEX IF NOT EXISTS idx_alim_reg_fecha
  ON alim_registros (usuario_id, fecha);
-- Idempotencia: el POST hace ON CONFLICT DO NOTHING sobre esta llave, así un
-- reintento sin señal nunca duplica. En SQLite los NULL son distintos entre sí
-- dentro de un índice único, así que los registros sin clave no chocan.
CREATE UNIQUE INDEX IF NOT EXISTS idx_alim_reg_clave
  ON alim_registros (usuario_id, clave);

-- Freno de fuerza bruta en el login: tras 8 fallos, 15 minutos de bloqueo
CREATE TABLE IF NOT EXISTS intentos_login (
  usuario         TEXT PRIMARY KEY,
  fallos          INTEGER NOT NULL DEFAULT 0,
  bloqueado_hasta INTEGER,         -- epoch en milisegundos, NULL = sin bloqueo
  actualizado     INTEGER          -- epoch ms del último intento. Se crea una
                                   -- fila por CADA nombre tecleado, exista o no
                                   -- la cuenta, así que hace falta esta marca
                                   -- para poder purgar las que ya no sirven.
);

CREATE TABLE IF NOT EXISTS movimientos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER,          -- dueño; NULL = dato del Excel sin adoptar
  anio       INTEGER NOT NULL,
  mes        INTEGER NOT NULL CHECK (mes BETWEEN 1 AND 12),
  tipo       TEXT    NOT NULL CHECK (tipo IN ('ingreso', 'gasto')),
  monto      REAL    NOT NULL DEFAULT 0,
  concepto   TEXT    NOT NULL,
  estado     TEXT,             -- 'OK' pagado o recibido | 'PDT' pendiente. Ya no
                               -- existe "sin marcar": el servidor exige uno de
                               -- los dos
  nota       TEXT,
  recibido_el TEXT             -- ingresos: AAAA-MM-DD en que se recibió. Es lo
                               -- que lo hace «bolsillo» (ver la tabla pagos);
                               -- vacío en los ingresos en OK de antes de
                               -- activar esa funcionalidad
);
CREATE INDEX IF NOT EXISTS idx_mov_anio_mes ON movimientos (anio, mes);
CREATE INDEX IF NOT EXISTS idx_mov_usuario ON movimientos (usuario_id);

-- «Plata por bolsillos» (funcionalidad opcional, se activa por cuenta desde ➕):
-- de qué bolsillo salió la plata de cada gasto. Un bolsillo es un ingreso ya
-- recibido (movimientos en OK con recibido_el) o el neto de mensajería de un
-- mes desde el arranque (ajustes.bolsillos_desde). Las reglas las hace cumplir
-- el servidor (src/bolsillos.js): ningún gasto pasa a OK sin pagos que cubran
-- lo que le falta, y a ningún bolsillo se le carga más de lo que tiene.
CREATE TABLE IF NOT EXISTS pagos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id    INTEGER NOT NULL,
  movimiento_id INTEGER NOT NULL,   -- el gasto que se paga
  item_id       INTEGER,            -- el abono (movimiento_items.id) al que
                                    -- corresponde; NULL = pago hecho al marcar
                                    -- el gasto como OK
  origen        TEXT    NOT NULL CHECK (origen IN ('ingreso', 'mensajeria')),
  origen_id     INTEGER NOT NULL,   -- 'ingreso': id del movimiento
                                    -- 'mensajeria': mes del neto, como AAAAMM
  monto         REAL    NOT NULL CHECK (monto > 0),
  fecha         TEXT    NOT NULL    -- AAAA-MM-DD en que se pagó
);
CREATE INDEX IF NOT EXISTS idx_pagos_origen ON pagos (usuario_id, origen, origen_id);
CREATE INDEX IF NOT EXISTS idx_pagos_mov ON pagos (movimiento_id);
CREATE INDEX IF NOT EXISTS idx_pagos_item ON pagos (item_id);

CREATE TABLE IF NOT EXISTS deudas (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id  INTEGER,
  anio        INTEGER NOT NULL,
  acreedor    TEXT    NOT NULL,
  monto_total REAL    NOT NULL DEFAULT 0,
  saldo       REAL    NOT NULL DEFAULT 0,
  estado      TEXT    NOT NULL DEFAULT 'PDT',
  nota        TEXT
);
CREATE INDEX IF NOT EXISTS idx_deudas_anio ON deudas (anio);
CREATE INDEX IF NOT EXISTS idx_deudas_usuario ON deudas (usuario_id);

-- Gastos parciales: desglose de consumo de un movimiento (p. ej. el
-- presupuesto "Mercado" se va gastando en Carne, Arroz, …). El monto del
-- movimiento es el presupuesto; estos ítems son el consumo registrado.
CREATE TABLE IF NOT EXISTS movimiento_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id    INTEGER,
  movimiento_id INTEGER NOT NULL,
  fecha         TEXT,            -- YYYY-MM-DD (opcional)
  concepto      TEXT,
  monto         REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_mov_items_mov ON movimiento_items (movimiento_id);
CREATE INDEX IF NOT EXISTS idx_movit_usuario ON movimiento_items (usuario_id);

-- Registros individuales del trabajo de mensajería: varios por día y por
-- categoría. tipo: 'ingreso' | 'moto' (gasolina, despinches, mantenimiento…)
-- | 'otros' (cualquier otro gasto del día).
CREATE TABLE IF NOT EXISTS mensajeria_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER,
  fecha      TEXT NOT NULL,           -- YYYY-MM-DD
  tipo       TEXT NOT NULL CHECK (tipo IN ('ingreso', 'moto', 'otros')),
  monto      REAL NOT NULL DEFAULT 0,
  concepto   TEXT
);
CREATE INDEX IF NOT EXISTS idx_mens_items_fecha ON mensajeria_items (fecha);
CREATE INDEX IF NOT EXISTS idx_mens_usuario ON mensajeria_items (usuario_id);

-- Arqueo: dónde está la plata (billeteras, cuentas, efectivo). Saldo único
-- por usuario (no por mes); se concilia contra el neto de mensajería del mes.
CREATE TABLE IF NOT EXISTS franjas (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER,
  nombre     TEXT NOT NULL,
  monto      REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_franjas_usuario ON franjas (usuario_id);
