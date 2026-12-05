/* Pruebas de cifrado en reposo, respaldos y restauración:  npm test
   Trabajan en una carpeta temporal: no tocan data/ ni la clave real. */
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { abrir, claveCreadaEn, ErrorBDDanada } = require('../db');
const { crearServicioReservas } = require('../reservas');
const { crearCifrador, cargarClave, ErrorClave } = require('../cifrado');
const { crearRespaldo, listarRespaldos, restaurarRespaldo, limpiarAntiguos } = require('../respaldos');

let carpeta;
let rutaBD;
let rutaClave;
let carpetaRespaldos;

function manana() {
    const f = new Date();
    f.setDate(f.getDate() + 1);
    return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}

const cita = (extra = {}) => ({
    cliente: 'Laura Restrepo', telefono: '3109876543', servicio: 'facial',
    profesional: 'maria', fecha: manana(), hora: '09:00', horaFin: '09:30', ...extra,
});

beforeEach(() => {
    carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'serena-prueba-'));
    rutaBD = path.join(carpeta, 'data', 'serena.db');
    rutaClave = path.join(carpeta, 'clave', 'serena.key');
    carpetaRespaldos = path.join(carpeta, 'respaldos');
});

afterEach(() => fs.rmSync(carpeta, { recursive: true, force: true }));

test('nombre y teléfono se guardan cifrados y la API los devuelve legibles', () => {
    const db = abrir(rutaBD, { rutaClave });
    assert.equal(claveCreadaEn(db), rutaClave);
    const creada = crearServicioReservas(db).crear(cita());
    assert.equal(creada.cliente, 'Laura Restrepo');
    assert.equal(creada.telefono, '3109876543');

    const fila = db.prepare('SELECT cliente, telefono FROM reservas').get();
    assert.match(fila.cliente, /^c1:/);
    assert.ok(!fila.cliente.includes('Laura'));
    assert.ok(!fila.telefono.includes('3109876543'));
    db.close();

    // En el archivo tampoco aparecen.
    const bytes = fs.readFileSync(rutaBD);
    assert.ok(!bytes.includes('Laura Restrepo') && !bytes.includes('3109876543'));
});

test('al reabrir se usa la misma clave y no se crea otra', () => {
    abrir(rutaBD, { rutaClave }).close();
    const clave = fs.readFileSync(rutaClave, 'utf8');
    const db = abrir(rutaBD, { rutaClave });
    assert.equal(claveCreadaEn(db), null);
    assert.equal(fs.readFileSync(rutaClave, 'utf8'), clave);
    db.close();
});

test('sin el archivo de clave o con otra clave no se abre la base', () => {
    const db = abrir(rutaBD, { rutaClave });
    crearServicioReservas(db).crear(cita());
    db.close();

    const otra = path.join(carpeta, 'otra.key');
    assert.throws(() => abrir(rutaBD, { rutaClave: otra }), ErrorClave);
    assert.ok(!fs.existsSync(otra), 'no debe crear una clave nueva para una base ya cifrada');

    assert.throws(() => abrir(rutaBD, { claveMaestra: crypto.randomBytes(32) }), ErrorClave);
});

test('la migración cifra las citas que ya existían', () => {
    // Base en versión 2 (antes del cifrado) con una cita en texto plano.
    fs.mkdirSync(path.dirname(rutaBD), { recursive: true });
    const vieja = new DatabaseSync(rutaBD);
    vieja.exec(`
        CREATE TABLE usuarios (id INTEGER PRIMARY KEY, usuario TEXT, nombre TEXT, rol TEXT, clave_hash TEXT,
            activo INTEGER DEFAULT 1, creado_en TEXT);
        CREATE TABLE sesiones (token_hash TEXT PRIMARY KEY, usuario_id INTEGER, expira_en INTEGER);
        CREATE TABLE reservas (id TEXT PRIMARY KEY, cliente TEXT NOT NULL, telefono TEXT NOT NULL, servicio TEXT,
            profesional TEXT, fecha TEXT, hora TEXT, estado TEXT DEFAULT 'agendada', creada_en TEXT, creada_por INTEGER,
            modificada_en TEXT, atendida_en TEXT, cancelada_en TEXT, hora_fin TEXT);
        INSERT INTO reservas (id, cliente, telefono, servicio, profesional, fecha, hora, hora_fin, creada_en)
            VALUES ('r1', 'Sofía Vélez', '3001112233', 'masaje', 'ximena', '${manana()}', '10:00', '10:30', 'x');
        PRAGMA user_version = 2;
    `);
    vieja.close();

    const db = abrir(rutaBD, { rutaClave });
    const fila = db.prepare("SELECT cliente, telefono FROM reservas WHERE id = 'r1'").get();
    assert.match(fila.cliente, /^c1:/);
    assert.equal(crearServicioReservas(db).obtener('r1').cliente, 'Sofía Vélez');
    db.close();
});

test('respaldar y restaurar recupera las citas', () => {
    const db = abrir(rutaBD, { rutaClave });
    const reservas = crearServicioReservas(db);
    const primera = reservas.crear(cita());
    const ruta = crearRespaldo(db, { carpeta: carpetaRespaldos });

    // El respaldo está cifrado: no contiene datos legibles ni la cabecera de SQLite.
    const bytes = fs.readFileSync(ruta);
    assert.ok(!bytes.includes('SQLite format') && !bytes.includes('Laura'));

    // Después del respaldo se agrega otra cita y se "pierde" la base.
    reservas.crear(cita({ hora: '10:00', horaFin: '10:30' }));
    db.close();

    const { clave } = cargarClave(rutaClave, { crearSiFalta: false });
    const anterior = restaurarRespaldo(ruta, { rutaBD, cifrador: crearCifrador(clave) });
    assert.ok(fs.existsSync(anterior), 'la base anterior se guarda aparte');

    const restaurada = abrir(rutaBD, { rutaClave });
    const citas = crearServicioReservas(restaurada).delDia(primera.fecha);
    assert.deepEqual(citas.map((c) => c.id), [primera.id]);
    assert.equal(citas[0].cliente, 'Laura Restrepo');
    restaurada.close();
});

test('un respaldo no se restaura con otra clave', () => {
    const db = abrir(rutaBD, { rutaClave });
    const ruta = crearRespaldo(db, { carpeta: carpetaRespaldos });
    db.close();
    const ajeno = crearCifrador(crypto.randomBytes(32));
    assert.throws(() => restaurarRespaldo(ruta, { rutaBD, cifrador: ajeno }), ErrorClave);
    assert.ok(fs.existsSync(rutaBD), 'la base actual queda intacta');
});

test('solo se conservan los respaldos más recientes', () => {
    const db = abrir(rutaBD, { rutaClave });
    for (let i = 0; i < 4; i++) crearRespaldo(db, { carpeta: carpetaRespaldos, conservar: 10 });
    db.close();
    assert.equal(listarRespaldos(carpetaRespaldos).length, 4);
    limpiarAntiguos(carpetaRespaldos, 2);
    assert.equal(listarRespaldos(carpetaRespaldos).length, 2);
    assert.deepEqual(fs.readdirSync(carpetaRespaldos).filter((n) => n.endsWith('.tmp')), []);
});

test('una base dañada se detecta al abrir', () => {
    const db = abrir(rutaBD, { rutaClave });
    const reservas = crearServicioReservas(db);
    for (const hora of ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00']) {
        reservas.crear(cita({ hora, horaFin: hora.replace(':00', ':30') }));
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();

    // Se estropea la segunda página del archivo (como un corte en plena escritura).
    const bytes = fs.readFileSync(rutaBD);
    const tamPagina = bytes.readUInt16BE(16) || 65536;
    bytes.fill(0xab, tamPagina, tamPagina * 2);
    fs.writeFileSync(rutaBD, bytes);

    assert.throws(() => abrir(rutaBD, { rutaClave }), (error) =>
        error instanceof ErrorBDDanada || /malformed|not a database|corrupt/i.test(error.message));
});
