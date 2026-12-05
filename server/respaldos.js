/* =========================================================
   Respaldos de la base de datos: copia consistente (VACUUM INTO),
   comprimida y cifrada con la clave maestra. Se hacen solos mientras
   el servidor está encendido; se restauran con  npm run restaurar
   ========================================================= */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { cifradorDe } = require('./db');

const MARCA = Buffer.from('SERENA-R1');
const EXTENSION = '.respaldo';

function sello(fecha = new Date()) {
    const d = (n) => String(n).padStart(2, '0');
    return `${fecha.getFullYear()}-${d(fecha.getMonth() + 1)}-${d(fecha.getDate())}` +
        `_${d(fecha.getHours())}-${d(fecha.getMinutes())}-${d(fecha.getSeconds())}`;
}

/** Escribe un archivo completo y lo deja en disco antes de darle su nombre final. */
function escribirSeguro(ruta, datos) {
    const temporal = `${ruta}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(temporal, 'w');
    try {
        fs.writeSync(fd, datos);
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    fs.renameSync(temporal, ruta);
}

/** Respaldos de la carpeta, del más reciente al más antiguo. */
function listarRespaldos(carpeta = config.CARPETA_RESPALDOS) {
    if (!fs.existsSync(carpeta)) return [];
    return fs.readdirSync(carpeta)
        .filter((nombre) => nombre.endsWith(EXTENSION))
        .map((nombre) => {
            const ruta = path.join(carpeta, nombre);
            const info = fs.statSync(ruta);
            return { nombre, ruta, fecha: info.mtime, tamano: info.size };
        })
        .sort((a, b) => b.fecha - a.fecha || b.nombre.localeCompare(a.nombre));
}

/** Borra los respaldos más antiguos y deja los `conservar` más recientes. */
function limpiarAntiguos(carpeta = config.CARPETA_RESPALDOS, conservar = config.RESPALDOS_A_CONSERVAR) {
    for (const viejo of listarRespaldos(carpeta).slice(conservar)) fs.rmSync(viejo.ruta, { force: true });
}

/** Crea un respaldo cifrado de `db` y devuelve su ruta. */
function crearRespaldo(db, { carpeta = config.CARPETA_RESPALDOS, conservar = config.RESPALDOS_A_CONSERVAR } = {}) {
    fs.mkdirSync(carpeta, { recursive: true });
    const copia = path.join(carpeta, `copia-${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
        db.exec(`VACUUM INTO '${copia.replace(/'/g, "''")}'`);
        const cifrado = cifradorDe(db).archivo(zlib.gzipSync(fs.readFileSync(copia)));
        let destino = path.join(carpeta, `serena-${sello()}${EXTENSION}`);
        for (let n = 2; fs.existsSync(destino); n++) {
            destino = path.join(carpeta, `serena-${sello()}-${n}${EXTENSION}`);
        }
        escribirSeguro(destino, Buffer.concat([MARCA, cifrado]));
        limpiarAntiguos(carpeta, conservar);
        return destino;
    } finally {
        fs.rmSync(copia, { force: true });
    }
}

/** Lee un respaldo y devuelve el contenido de la base de datos (sin cifrar). */
function leerRespaldo(ruta, cifrador) {
    const datos = fs.readFileSync(ruta);
    if (!datos.subarray(0, MARCA.length).equals(MARCA)) {
        throw new Error(`${path.basename(ruta)} no es un respaldo de Serena.`);
    }
    return zlib.gunzipSync(cifrador.leerArchivo(datos.subarray(MARCA.length)));
}

/**
 * Reemplaza la base de datos por el respaldo. La base actual (con sus archivos -wal y -shm)
 * no se borra: se renombra a "<bd>.antes-de-restaurar-<fecha>". Devuelve esa ruta (o null).
 * El servidor debe estar apagado.
 */
function restaurarRespaldo(rutaRespaldo, { rutaBD = config.RUTA_BD, cifrador }) {
    const contenido = leerRespaldo(rutaRespaldo, cifrador);

    // Revisar la copia antes de tocar la base actual.
    fs.mkdirSync(path.dirname(rutaBD), { recursive: true });
    const temporal = `${rutaBD}.restaurando`;
    for (const extra of ['', '-wal', '-shm']) fs.rmSync(temporal + extra, { force: true });
    escribirSeguro(temporal, contenido);
    const prueba = new DatabaseSync(temporal);
    try {
        const revision = prueba.prepare('PRAGMA integrity_check').get();
        if (Object.values(revision)[0] !== 'ok') throw new Error('El respaldo está dañado.');
    } catch (error) {
        prueba.close();
        fs.rmSync(temporal, { force: true });
        throw error;
    }
    prueba.close();

    let anterior = null;
    if (fs.existsSync(rutaBD)) {
        anterior = `${rutaBD}.antes-de-restaurar-${sello()}`;
        for (const extra of ['', '-wal', '-shm']) {
            if (fs.existsSync(rutaBD + extra)) fs.renameSync(rutaBD + extra, anterior + extra);
        }
    }
    fs.renameSync(temporal, rutaBD);
    return anterior;
}

/**
 * Respalda al arrancar si el último respaldo es más viejo que `cadaHoras`, y vuelve a revisar
 * cada 15 minutos. Un fallo se informa pero no detiene el servidor. Devuelve una función para detenerlo.
 */
function programarRespaldos(db, {
    carpeta = config.CARPETA_RESPALDOS,
    cadaHoras = config.RESPALDO_CADA_HORAS,
    registrar = console,
} = {}) {
    function revisar() {
        try {
            const ultimo = listarRespaldos(carpeta)[0];
            if (ultimo && Date.now() - ultimo.fecha.getTime() < cadaHoras * 3600_000) return;
            const ruta = crearRespaldo(db, { carpeta });
            registrar.log(`💾 Respaldo guardado: ${ruta}`);
        } catch (error) {
            registrar.error(`⚠️  No se pudo hacer el respaldo automático: ${error.message}`);
        }
    }
    revisar();
    const temporizador = setInterval(revisar, 15 * 60_000);
    temporizador.unref();
    return () => clearInterval(temporizador);
}

module.exports = { crearRespaldo, listarRespaldos, restaurarRespaldo, programarRespaldos, limpiarAntiguos };
