/* =========================================================
   Cifrado en reposo (AES-256-GCM).
   - Una clave maestra de 32 bytes vive en un archivo aparte de la base de datos
     (RUTA_CLAVE). Sin ese archivo no se pueden leer ni los datos de las clientas
     ni los respaldos: hay que guardar una copia en un lugar seguro.
   - De la clave maestra se derivan dos claves: una para los campos personales
     (nombre y teléfono de la clienta) y otra para los archivos de respaldo.
   ========================================================= */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ALGORITMO = 'aes-256-gcm';
const PREFIJO_CAMPO = 'c1:';

class ErrorClave extends Error {}

/** Lee la clave maestra; si no existe y `crearSiFalta`, la genera. */
function cargarClave(ruta, { crearSiFalta }) {
    if (fs.existsSync(ruta)) {
        const texto = fs.readFileSync(ruta, 'utf8').trim();
        if (!/^[0-9a-f]{64}$/i.test(texto)) {
            throw new ErrorClave(`El archivo de clave ${ruta} está dañado (debe tener 64 caracteres hexadecimales).`);
        }
        return { clave: Buffer.from(texto, 'hex'), creada: false };
    }
    if (!crearSiFalta) {
        throw new ErrorClave(
            `No se encontró la clave de cifrado en ${ruta}.\n` +
            '   La base de datos tiene información cifrada y sin esa clave no se puede leer.\n' +
            '   Copia ahí el archivo serena.key que guardaste (o indica su ubicación con RUTA_CLAVE).');
    }
    const clave = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    // 'wx': nunca sobrescribir una clave existente.
    fs.writeFileSync(ruta, clave.toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
    return { clave, creada: true };
}

function cifrar(clave, datos) {
    const iv = crypto.randomBytes(12);
    const cifrador = crypto.createCipheriv(ALGORITMO, clave, iv);
    const contenido = Buffer.concat([cifrador.update(datos), cifrador.final()]);
    return Buffer.concat([iv, cifrador.getAuthTag(), contenido]);
}

function descifrar(clave, paquete) {
    const descifrador = crypto.createDecipheriv(ALGORITMO, clave, paquete.subarray(0, 12));
    descifrador.setAuthTag(paquete.subarray(12, 28));
    return Buffer.concat([descifrador.update(paquete.subarray(28)), descifrador.final()]);
}

/** Herramientas de cifrado a partir de la clave maestra. */
function crearCifrador(claveMaestra) {
    const derivar = (uso) => Buffer.from(crypto.hkdfSync('sha256', claveMaestra, Buffer.alloc(0), `serena-${uso}`, 32));
    const claveCampos = derivar('campos');
    const claveRespaldos = derivar('respaldos');

    return {
        /** Texto -> "c1:<base64>" para guardar en la base de datos. */
        campo(texto) {
            return PREFIJO_CAMPO + cifrar(claveCampos, Buffer.from(String(texto), 'utf8')).toString('base64');
        },
        /** Inverso de `campo`. Un valor sin prefijo (anterior al cifrado) se devuelve igual. */
        leerCampo(valor) {
            if (typeof valor !== 'string' || !valor.startsWith(PREFIJO_CAMPO)) return valor;
            try {
                return descifrar(claveCampos, Buffer.from(valor.slice(PREFIJO_CAMPO.length), 'base64')).toString('utf8');
            } catch {
                throw new ErrorClave('La clave de cifrado no corresponde a esta base de datos.');
            }
        },
        archivo: (datos) => cifrar(claveRespaldos, datos),
        leerArchivo(datos) {
            try {
                return descifrar(claveRespaldos, datos);
            } catch {
                throw new ErrorClave('No se pudo descifrar el respaldo: está dañado o se hizo con otra clave.');
            }
        },
    };
}

module.exports = { cargarClave, crearCifrador, ErrorClave };
