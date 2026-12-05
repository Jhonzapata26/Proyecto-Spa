/* =========================================================
   Certificados para HTTPS en la red local (sin dependencias).
   - Una autoridad de certificación propia ("Serena CA local", 10 años) que se
     instala una sola vez en los celulares y equipos que usan el sistema.
   - Un certificado del servidor firmado por ella con las IP y nombres actuales
     del equipo. Se renueva solo si cambian (p. ej. el router le dio otra IP)
     o si le queda poco para vencer. Dura 397 días (límite que aceptan iPhone y Chrome).
   Claves EC P-256 y firmas ECDSA-SHA256. El X.509 se arma en DER a mano.
   ========================================================= */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIAS_CA = 3650;
const DIAS_SERVIDOR = 397;
const RENOVAR_ANTES_DIAS = 30;
const ORGANIZACION = 'Serena Centro Estetico';

/* ---------- DER (ASN.1) mínimo ---------- */

function largo(n) {
    if (n < 0x80) return Buffer.from([n]);
    const bytes = [];
    for (let x = n; x > 0; x >>= 8) bytes.unshift(x & 0xff);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (etiqueta, ...partes) => {
    const contenido = Buffer.concat(partes);
    return Buffer.concat([Buffer.from([etiqueta]), largo(contenido.length), contenido]);
};
const secuencia = (...partes) => tlv(0x30, ...partes);
const conjunto = (...partes) => tlv(0x31, ...partes);
const octetos = (datos) => tlv(0x04, datos);
const booleano = (valor) => tlv(0x01, Buffer.from([valor ? 0xff : 0x00]));
const utf8 = (texto) => tlv(0x0c, Buffer.from(texto, 'utf8'));
/** Etiqueta de contexto [n]: construida (EXPLICIT) o primitiva (IMPLICIT). */
const contexto = (n, construida, ...partes) => tlv((construida ? 0xa0 : 0x80) | n, ...partes);
const bits = (datos, sinUsar = 0) => tlv(0x03, Buffer.from([sinUsar]), datos);

function entero(datos) {
    let b = Buffer.from(datos);
    while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
    if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
    return tlv(0x02, b);
}

function oid(texto) {
    const n = texto.split('.').map(Number);
    const bytes = [40 * n[0] + n[1]];
    for (const valor of n.slice(2)) {
        const grupo = [valor & 0x7f];
        for (let x = valor >> 7; x > 0; x >>= 7) grupo.unshift((x & 0x7f) | 0x80);
        bytes.push(...grupo);
    }
    return tlv(0x06, Buffer.from(bytes));
}

function tiempo(fecha) {
    const t = fecha.toISOString().replace(/[-:T]/g, '').slice(0, 14); // AAAAMMDDhhmmss
    return fecha.getUTCFullYear() < 2050
        ? tlv(0x17, Buffer.from(`${t.slice(2)}Z`)) // UTCTime
        : tlv(0x18, Buffer.from(`${t}Z`)); // GeneralizedTime
}

const OID = {
    ecdsaSha256: '1.2.840.10045.4.3.2',
    nombreComun: '2.5.4.3',
    organizacion: '2.5.4.10',
    restricciones: '2.5.29.19',
    usoClave: '2.5.29.15',
    usoExtendido: '2.5.29.37',
    autenticacionServidor: '1.3.6.1.5.5.7.3.1',
    nombresAlternativos: '2.5.29.17',
    idClaveSujeto: '2.5.29.14',
    idClaveAutoridad: '2.5.29.35',
};

const algoritmoFirma = () => secuencia(oid(OID.ecdsaSha256));

function nombre(comun) {
    return secuencia(
        conjunto(secuencia(oid(OID.organizacion), utf8(ORGANIZACION))),
        conjunto(secuencia(oid(OID.nombreComun), utf8(comun))),
    );
}

const extension = (id, valor, critica = false) =>
    secuencia(oid(id), ...(critica ? [booleano(true)] : []), octetos(valor));

/** IP en texto -> bytes (4 para IPv4, 16 para IPv6). */
function bytesIP(ip) {
    if (ip.includes('.')) return Buffer.from(ip.split('.').map(Number));
    const [izq, der = ''] = ip.split('::');
    const partes = (s) => (s ? s.split(':') : []);
    const relleno = 8 - partes(izq).length - partes(der).length;
    const grupos = ip.includes('::')
        ? [...partes(izq), ...Array(relleno).fill('0'), ...partes(der)]
        : partes(ip);
    return Buffer.concat(grupos.map((g) => { const b = Buffer.alloc(2); b.writeUInt16BE(parseInt(g, 16)); return b; }));
}

const idClave = (spki) => crypto.createHash('sha1').update(spki).digest();

/**
 * Crea un certificado X.509 v3 en PEM.
 * `emisor` = { nombre, clavePrivada, spki } (null: autofirmado con `clavePrivada`).
 */
function crearCertificado({ comun, clavePublica, clavePrivada, emisor = null, dias, esCA, nombres = [], ips = [], ahora = new Date() }) {
    const spki = clavePublica.export({ type: 'spki', format: 'der' });
    const desde = new Date(ahora.getTime() - 60 * 60_000); // margen por relojes desfasados
    const hasta = new Date(ahora.getTime() + dias * 86_400_000);
    const serie = crypto.randomBytes(16);
    serie[0] &= 0x7f;

    const extensiones = [
        extension(OID.restricciones, esCA ? secuencia(booleano(true), entero([0])) : secuencia(), true),
        // CA: keyCertSign + cRLSign (bits 5 y 6) | servidor: digitalSignature (bit 0).
        extension(OID.usoClave, esCA ? bits(Buffer.from([0x06]), 1) : bits(Buffer.from([0x80]), 7), true),
        extension(OID.idClaveSujeto, octetos(idClave(spki))),
    ];
    if (!esCA) {
        extensiones.push(
            extension(OID.usoExtendido, secuencia(oid(OID.autenticacionServidor))),
            extension(OID.nombresAlternativos, secuencia(
                ...nombres.map((n) => tlv(0x82, Buffer.from(n, 'ascii'))), // dNSName
                ...ips.map((ip) => tlv(0x87, bytesIP(ip))), // iPAddress
            )),
        );
    }
    const spkiEmisor = emisor ? emisor.spki : spki;
    extensiones.push(extension(OID.idClaveAutoridad, secuencia(contexto(0, false, idClave(spkiEmisor)))));

    const tbs = secuencia(
        contexto(0, true, entero([2])), // versión 3
        entero(serie),
        algoritmoFirma(),
        emisor ? emisor.nombre : nombre(comun),
        secuencia(tiempo(desde), tiempo(hasta)),
        nombre(comun),
        spki,
        contexto(3, true, secuencia(...extensiones)),
    );
    const firma = crypto.sign('sha256', tbs, emisor ? emisor.clavePrivada : clavePrivada);
    const der = secuencia(tbs, algoritmoFirma(), bits(firma));
    return aPEM(der, 'CERTIFICATE');
}

function aPEM(der, tipo) {
    const base64 = der.toString('base64').match(/.{1,64}/g).join('\n');
    return `-----BEGIN ${tipo}-----\n${base64}\n-----END ${tipo}-----\n`;
}

const nuevaClaveEC = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const clavePEM = (clave) => clave.export({ type: 'pkcs8', format: 'pem' });

/* ---------- Direcciones del equipo ---------- */

/** IP y nombres con que se puede llegar a este equipo (red local + localhost). */
function direccionesLocales() {
    const ips = new Set(['127.0.0.1', '::1']);
    for (const lista of Object.values(os.networkInterfaces())) {
        for (const d of lista || []) {
            if (!d.internal && d.family === 'IPv4') ips.add(d.address);
        }
    }
    const equipo = os.hostname().toLowerCase().replace(/[^a-z0-9.-]/g, '');
    const nombres = ['localhost', ...(equipo ? [equipo, `${equipo}.local`] : [])];
    return { ips: [...ips], nombres };
}

/* ---------- Archivos ---------- */

function escribirPrivado(ruta, texto) {
    fs.writeFileSync(ruta, texto, { mode: 0o600 });
}

/**
 * Deja listos la CA y el certificado del servidor en `carpeta` y los devuelve.
 * Resultado: { clave, certificado, ca (PEM), huellaCA, caCreada, servidorRenovado, rutaCA }.
 */
function prepararCertificados({ carpeta, ips, nombres, ahora = new Date() }) {
    fs.mkdirSync(carpeta, { recursive: true });
    const ruta = (n) => path.join(carpeta, n);

    // 1. Autoridad de certificación (se crea una vez; si falta, los equipos deben instalar la nueva).
    let caCreada = false;
    if (!fs.existsSync(ruta('serena-ca.crt')) || !fs.existsSync(ruta('serena-ca.key'))) {
        const { publicKey, privateKey } = nuevaClaveEC();
        const comun = `Serena CA local (${os.hostname()})`;
        const pem = crearCertificado({ comun, clavePublica: publicKey, clavePrivada: privateKey, dias: DIAS_CA, esCA: true, ahora });
        escribirPrivado(ruta('serena-ca.key'), clavePEM(privateKey));
        fs.writeFileSync(ruta('serena-ca.crt'), pem);
        fs.rmSync(ruta('servidor.crt'), { force: true });
        caCreada = true;
    }
    const caPEM = fs.readFileSync(ruta('serena-ca.crt'), 'utf8');
    const ca = new crypto.X509Certificate(caPEM);
    const caClave = crypto.createPrivateKey(fs.readFileSync(ruta('serena-ca.key')));

    // 2. Certificado del servidor: renovar si falta, no es de esta CA, vence pronto o cambiaron las direcciones.
    const necesitaRenovar = () => {
        if (!fs.existsSync(ruta('servidor.crt')) || !fs.existsSync(ruta('servidor.key'))) return true;
        const actual = new crypto.X509Certificate(fs.readFileSync(ruta('servidor.crt')));
        if (!actual.verify(ca.publicKey)) return true;
        if (new Date(actual.validTo).getTime() - ahora.getTime() < RENOVAR_ANTES_DIAS * 86_400_000) return true;
        return ips.some((ip) => !actual.checkIP(ip)) || nombres.some((n) => !actual.checkHost(n, { wildcards: false }));
    };

    let servidorRenovado = false;
    if (necesitaRenovar()) {
        const { publicKey, privateKey } = nuevaClaveEC();
        const emisor = {
            nombre: sujetoDER(ca),
            clavePrivada: caClave,
            spki: ca.publicKey.export({ type: 'spki', format: 'der' }),
        };
        const pem = crearCertificado({
            comun: nombres.find((n) => n !== 'localhost') || 'localhost',
            clavePublica: publicKey, emisor, dias: DIAS_SERVIDOR, esCA: false, nombres, ips, ahora,
        });
        escribirPrivado(ruta('servidor.key'), clavePEM(privateKey));
        fs.writeFileSync(ruta('servidor.crt'), pem);
        servidorRenovado = true;
    }

    return {
        clave: fs.readFileSync(ruta('servidor.key'), 'utf8'),
        certificado: fs.readFileSync(ruta('servidor.crt'), 'utf8'),
        ca: caPEM,
        huellaCA: ca.fingerprint256,
        caCreada,
        servidorRenovado,
        rutaCA: ruta('serena-ca.crt'),
    };
}

/** Elementos DER seguidos dentro de `datos`: [{ etiqueta, bruto, contenido }]. */
function leerDER(datos) {
    const elementos = [];
    let i = 0;
    while (i < datos.length) {
        const etiqueta = datos[i];
        let n = datos[i + 1];
        let cabecera = 2;
        if (n & 0x80) {
            const bytes = n & 0x7f;
            n = 0;
            for (let k = 0; k < bytes; k++) n = n * 256 + datos[i + 2 + k];
            cabecera += bytes;
        }
        elementos.push({ etiqueta, bruto: datos.subarray(i, i + cabecera + n), contenido: datos.subarray(i + cabecera, i + cabecera + n) });
        i += cabecera + n;
    }
    return elementos;
}

/** Sujeto de un certificado tal cual (bytes DER): será el emisor de los que firme. */
function sujetoDER(certificado) {
    const [cert] = leerDER(certificado.raw);
    const [tbs] = leerDER(cert.contenido);
    // TBS: [0] versión, serie, algoritmo, emisor, validez, sujeto, ...
    return leerDER(tbs.contenido)[5].bruto;
}

module.exports = { prepararCertificados, direccionesLocales, crearCertificado };
