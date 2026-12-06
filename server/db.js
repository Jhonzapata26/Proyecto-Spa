/* =========================================================
   Base de datos SQLite (archivo local en data/serena.db).
   Usa el módulo sqlite que trae Node (sin dependencias extra).
   ========================================================= */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { RUTA_BD, RUTA_CLAVE } = require('./config');
const { cargarClave, crearCifrador, ErrorClave } = require('./cifrado');

// Cada migración se aplica una sola vez; PRAGMA user_version guarda la última aplicada.
// Puede ser SQL o una función (db, cifrador) para las que necesitan JavaScript.
const MIGRACIONES = [
    `
    CREATE TABLE usuarios (
        id          INTEGER PRIMARY KEY,
        usuario     TEXT NOT NULL UNIQUE COLLATE NOCASE,
        nombre      TEXT NOT NULL,
        rol         TEXT NOT NULL CHECK (rol IN ('admin', 'recepcionista')),
        clave_hash  TEXT NOT NULL,
        activo      INTEGER NOT NULL DEFAULT 1,
        creado_en   TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE sesiones (
        token_hash  TEXT PRIMARY KEY,
        usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
        expira_en   INTEGER NOT NULL
    );

    CREATE TABLE reservas (
        id            TEXT PRIMARY KEY,
        cliente       TEXT NOT NULL,
        telefono      TEXT NOT NULL,
        servicio      TEXT NOT NULL,
        profesional   TEXT NOT NULL,
        fecha         TEXT NOT NULL,
        hora          TEXT NOT NULL,
        estado        TEXT NOT NULL DEFAULT 'agendada'
                      CHECK (estado IN ('agendada', 'atendida', 'cancelada')),
        creada_en     TEXT NOT NULL,
        creada_por    INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
        modificada_en TEXT,
        atendida_en   TEXT,
        cancelada_en  TEXT
    );

    -- Garantía final contra dobles reservas (HU #06), aunque lleguen dos al mismo tiempo.
    CREATE UNIQUE INDEX reservas_sin_cruce
        ON reservas (fecha, hora, profesional)
        WHERE estado <> 'cancelada';

    CREATE INDEX reservas_por_fecha ON reservas (fecha);
    CREATE INDEX reservas_por_estado ON reservas (estado, fecha, hora);
    `,
    // 2: hora de finalización. Las citas que ya existían quedan de 30 minutos (una franja).
    `
    ALTER TABLE reservas ADD COLUMN hora_fin TEXT;
    UPDATE reservas SET hora_fin = printf('%02d:%02d',
        (CAST(substr(hora, 1, 2) AS INTEGER) * 60 + CAST(substr(hora, 4, 2) AS INTEGER) + 30) / 60,
        (CAST(substr(hora, 1, 2) AS INTEGER) * 60 + CAST(substr(hora, 4, 2) AS INTEGER) + 30) % 60);
    `,
    // 3: cifrado en reposo del nombre y teléfono de las clientas; tabla de ajustes internos.
    (db, cifrador) => {
        db.exec('CREATE TABLE ajustes (clave TEXT PRIMARY KEY, valor TEXT NOT NULL)');
        // Permite saber al abrir si la clave cargada es la correcta.
        db.prepare("INSERT INTO ajustes (clave, valor) VALUES ('prueba_clave', ?)").run(cifrador.campo(TEXTO_PRUEBA));
        const actualizar = db.prepare('UPDATE reservas SET cliente = ?, telefono = ? WHERE id = ?');
        for (const fila of db.prepare('SELECT id, cliente, telefono FROM reservas').all()) {
            actualizar.run(cifrador.campo(fila.cliente), cifrador.campo(fila.telefono), fila.id);
        }
    },
    // 4: cola de avisos por Telegram. Cada aviso se guarda antes de enviarse (un corte de internet
    // o de luz no lo pierde). `texto` va cifrado: lleva el nombre de la clienta.
    // `clave` evita repetir la agenda diaria o un recordatorio; los tiempos en milisegundos (Date.now()).
    `
    CREATE TABLE notificaciones (
        id               INTEGER PRIMARY KEY,
        clave            TEXT UNIQUE,
        chat_id          TEXT NOT NULL,
        texto            TEXT NOT NULL,
        estado           TEXT NOT NULL DEFAULT 'pendiente'
                         CHECK (estado IN ('pendiente', 'enviada', 'vencida')),
        creada_en        INTEGER NOT NULL,
        vence_en         INTEGER NOT NULL,
        proximo_intento  INTEGER NOT NULL,
        intentos         INTEGER NOT NULL DEFAULT 0,
        enviada_en       INTEGER,
        error            TEXT
    );
    CREATE INDEX notificaciones_por_enviar ON notificaciones (estado, proximo_intento);
    `,
];

const TEXTO_PRUEBA = 'serena';
const estados = new WeakMap();

class ErrorBDDanada extends Error {}

/** Herramientas de cifrado de la base de datos abierta con `abrir`. */
function cifradorDe(db) {
    const estado = estados.get(db);
    if (!estado) throw new Error('La base de datos no se abrió con abrir().');
    return estado.cifrador;
}

/** Ruta del archivo de clave si se acaba de crear al abrir esta base (para avisar que se respalde). */
function claveCreadaEn(db) {
    return estados.get(db)?.claveCreadaEn ?? null;
}

/** Si al abrir se creó la clave de cifrado, avisa en consola que hay que guardar una copia. */
function avisarClaveNueva(db) {
    const ruta = claveCreadaEn(db);
    if (!ruta) return;
    console.warn(`\n🔑 Se creó la clave de cifrado en: ${ruta}\n` +
        '   Guarda una copia en un lugar seguro (por ejemplo una USB que no se quede en el local).\n' +
        '   Sin ella no se pueden leer los datos de las clientas ni los respaldos.\n');
}

/** Valor de prueba guardado al crear la clave (null si la base aún no tiene). */
function leerPruebaClave(db) {
    const tabla = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ajustes'").get();
    if (!tabla) return null;
    const fila = db.prepare("SELECT valor FROM ajustes WHERE clave = 'prueba_clave'").get();
    return fila ? fila.valor : null;
}

/**
 * Abre la base de datos, revisa que no esté dañada, aplica migraciones y carga la clave de cifrado.
 * `claveMaestra` (Buffer de 32 bytes) reemplaza el archivo de clave; en memoria se usa una al azar.
 */
function abrir(ruta = RUTA_BD, { claveMaestra, rutaClave = RUTA_CLAVE } = {}) {
    const enMemoria = ruta === ':memory:';
    if (!enMemoria) fs.mkdirSync(path.dirname(ruta), { recursive: true });
    const db = new DatabaseSync(ruta);
    try {
        prepararBD(db, enMemoria, { claveMaestra, rutaClave });
    } catch (error) {
        db.close();
        throw error;
    }
    return db;
}

function prepararBD(db, enMemoria, { claveMaestra, rutaClave }) {
    db.exec(`
        PRAGMA journal_mode = WAL;     -- lecturas y escrituras sin bloquearse
        PRAGMA synchronous = FULL;     -- no perder datos ante un corte de energía (HU #09)
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
    `);

    // Un corte de energía en mal momento o un disco dañado: avisar en vez de seguir con datos rotos.
    if (!enMemoria) {
        const revision = db.prepare('PRAGMA quick_check').all().map((f) => Object.values(f)[0]);
        if (revision[0] !== 'ok') {
            throw new ErrorBDDanada(`La base de datos está dañada (${revision.slice(0, 3).join('; ')}).`);
        }
    }

    // La clave solo se crea si la base todavía no tiene nada cifrado con otra.
    const prueba = leerPruebaClave(db);
    let rutaClaveNueva = null;
    if (!claveMaestra) {
        if (enMemoria) {
            claveMaestra = crypto.randomBytes(32);
        } else {
            const resultado = cargarClave(rutaClave, { crearSiFalta: prueba === null });
            claveMaestra = resultado.clave;
            if (resultado.creada) rutaClaveNueva = rutaClave;
        }
    }
    const cifrador = crearCifrador(claveMaestra);
    if (prueba !== null && cifrador.leerCampo(prueba) !== TEXTO_PRUEBA) {
        throw new ErrorClave('La clave de cifrado no corresponde a esta base de datos.');
    }

    const version = db.prepare('PRAGMA user_version').get().user_version;
    for (let i = version; i < MIGRACIONES.length; i++) {
        db.exec('BEGIN');
        try {
            const migracion = MIGRACIONES[i];
            if (typeof migracion === 'function') migracion(db, cifrador);
            else db.exec(migracion);
            db.exec(`PRAGMA user_version = ${i + 1}`);
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    estados.set(db, { cifrador, claveCreadaEn: rutaClaveNueva });
}

/** Ejecuta `fn` dentro de una transacción. */
function transaccion(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const resultado = fn();
        db.exec('COMMIT');
        return resultado;
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

module.exports = { abrir, transaccion, cifradorDe, claveCreadaEn, avisarClaveNueva, ErrorBDDanada };
