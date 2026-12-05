/* Pruebas de HTTPS en la red local:  npm test
   Certificados en una carpeta temporal; servidor en un puerto libre. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { abrir } = require('../db');
const { crearApp } = require('../app');
const { crearServicioAuth } = require('../auth');
const { usaHttps } = require('../config');
const { prepararCertificados } = require('../certificados');
const { crearServidorWeb } = require('../servidor-web');

const DIRECCIONES = { ips: ['127.0.0.1', '::1', '192.168.50.10'], nombres: ['localhost', 'recepcion', 'recepcion.local'] };

let carpeta;
let tls;
let servidor;
let puerto;

/** Petición HTTP o HTTPS; con `confiar` se valida el certificado contra la CA de Serena. */
function pedir(protocolo, ruta, { metodo = 'GET', cuerpo, confiar = true } = {}) {
    return new Promise((resolver, rechazar) => {
        const modulo = protocolo === 'https' ? https : http;
        const opciones = {
            host: '127.0.0.1', port: puerto, path: ruta, method: metodo,
            headers: { 'Content-Type': 'application/json', 'X-Serena': '1', Host: `localhost:${puerto}` },
        };
        if (protocolo === 'https') Object.assign(opciones, { servername: 'localhost', ca: confiar ? tls.ca : undefined });
        const req = modulo.request(opciones, (res) => {
            let datos = '';
            res.on('data', (c) => { datos += c; });
            res.on('end', () => resolver({ status: res.statusCode, headers: res.headers, body: datos }));
        });
        req.on('error', rechazar);
        if (cuerpo) req.write(JSON.stringify(cuerpo));
        req.end();
    });
}

before(async () => {
    carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'serena-https-'));
    tls = prepararCertificados({ carpeta, ...DIRECCIONES });

    const db = abrir(':memory:');
    crearServicioAuth(db).crearUsuario({ usuario: 'admin', nombre: 'Admin', rol: 'admin', clave: 'clave-admin-123' });
    servidor = crearServidorWeb(crearApp(db, { certificadoCA: tls.ca }), tls);
    await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
    puerto = servidor.address().port;
});

after(() => {
    servidor.close();
    fs.rmSync(carpeta, { recursive: true, force: true });
});

test('HTTPS se activa solo fuera de este equipo, salvo que se fuerce', () => {
    assert.equal(usaHttps({ HOST: '127.0.0.1', HTTPS: 'auto' }), false);
    assert.equal(usaHttps({ HOST: 'localhost', HTTPS: 'auto' }), false);
    assert.equal(usaHttps({ HOST: '0.0.0.0', HTTPS: 'auto' }), true);
    assert.equal(usaHttps({ HOST: '0.0.0.0', HTTPS: '0' }), false);
    assert.equal(usaHttps({ HOST: '127.0.0.1', HTTPS: '1' }), true);
});

test('la CA y el certificado del servidor son válidos para las direcciones del equipo', () => {
    const ca = new crypto.X509Certificate(tls.ca);
    const servidorCert = new crypto.X509Certificate(tls.certificado);
    assert.equal(ca.ca, true);
    assert.equal(servidorCert.ca, false);
    assert.ok(servidorCert.checkIssued(ca) && servidorCert.verify(ca.publicKey));
    for (const ip of DIRECCIONES.ips) assert.ok(servidorCert.checkIP(ip), ip);
    for (const nombre of DIRECCIONES.nombres) assert.ok(servidorCert.checkHost(nombre), nombre);
    assert.deepEqual(servidorCert.keyUsage, ['1.3.6.1.5.5.7.3.1']); // autenticación de servidor

    // iPhone y Chrome no aceptan certificados de servidor de más de 825 / 398 días.
    const dias = (new Date(servidorCert.validTo) - new Date(servidorCert.validFrom)) / 86_400_000;
    assert.ok(dias <= 398, `dura ${dias} días`);
});

test('el certificado se renueva solo si cambian las direcciones; la CA se conserva', () => {
    const igual = prepararCertificados({ carpeta, ...DIRECCIONES });
    assert.equal(igual.servidorRenovado, false);
    assert.equal(igual.caCreada, false);

    const otraIP = prepararCertificados({ carpeta, ...DIRECCIONES, ips: [...DIRECCIONES.ips, '192.168.50.77'] });
    assert.equal(otraIP.servidorRenovado, true);
    assert.equal(otraIP.huellaCA, tls.huellaCA, 'los celulares no tienen que reinstalar nada');
    assert.ok(new crypto.X509Certificate(otraIP.certificado).checkIP('192.168.50.77'));

    const casiVencido = prepararCertificados({ carpeta, ...DIRECCIONES, ahora: new Date(Date.now() + 380 * 86_400_000) });
    assert.equal(casiVencido.servidorRenovado, true);
});

test('por HTTPS la conexión es válida con la CA de Serena', async () => {
    const r = await pedir('https', '/config.js');
    assert.equal(r.status, 200);
    assert.match(r.body, /SERENA_CONFIG/);
});

test('sin instalar la CA, el navegador no confía (es TLS de verdad)', async () => {
    await assert.rejects(pedir('https', '/config.js', { confiar: false }), /self-signed|unable to verify|certificate/i);
});

test('por HTTP se redirige a HTTPS, salvo la página del certificado', async () => {
    const r = await pedir('http', '/login.html');
    assert.equal(r.status, 301);
    assert.equal(r.headers.location, `https://localhost:${puerto}/login.html`);

    const api = await pedir('http', '/api/sesion', { metodo: 'POST', cuerpo: { usuario: 'admin', clave: 'clave-admin-123' } });
    assert.equal(api.status, 301, 'la contraseña nunca se procesa sin cifrar');

    const ca = await pedir('http', '/serena-ca.crt');
    assert.equal(ca.status, 200);
    assert.equal(ca.body, tls.ca);
    assert.match(ca.headers['content-type'], /x-x509-ca-cert/);
    assert.equal((await pedir('http', '/certificado.html')).status, 200);
});

test('la cookie de sesión lleva Secure por HTTPS', async () => {
    const r = await pedir('https', '/api/sesion', { metodo: 'POST', cuerpo: { usuario: 'admin', clave: 'clave-admin-123' } });
    assert.equal(r.status, 200);
    assert.match(r.headers['set-cookie'][0], /; Secure/);
});
