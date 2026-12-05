/* =========================================================
   Servidor web: HTTP (solo este equipo) o HTTPS (red local).
   En modo HTTPS un mismo puerto atiende las dos cosas: mira el primer byte
   de cada conexión (0x16 = inicio de TLS). Lo que llegue por HTTP se
   redirige a https://, salvo lo necesario para instalar el certificado
   (que hay que poder abrir antes de confiar en él).
   ========================================================= */
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

// Se sirven también por HTTP: página de instrucciones y el certificado de la CA.
const PERMITIDAS_SIN_TLS = new Set(['/certificado.html', '/serena-ca.crt', '/style.css', '/img/logo-serena.svg']);
const INICIO_TLS = 0x16;

/**
 * Devuelve un servidor con listen/close/on('error') como el de Node.
 * `tls` = { clave, certificado, ca } (PEM) o null para HTTP simple.
 */
function crearServidorWeb(app, tls = null) {
    if (!tls) return http.createServer(app);

    const seguro = https.createServer({ key: tls.clave, cert: tls.certificado + tls.ca }, app);

    const simple = http.createServer((req, res) => {
        const ruta = (req.url || '/').split('?')[0];
        if (PERMITIDAS_SIN_TLS.has(ruta) && (req.method === 'GET' || req.method === 'HEAD')) {
            app(req, res);
            return;
        }
        const host = req.headers.host || 'localhost';
        res.writeHead(301, { Location: `https://${host}${req.url || '/'}`, 'Content-Length': 0 });
        res.end();
    });

    const servidor = net.createServer((socket) => {
        // Si la conexión no manda nada, no dejarla abierta para siempre.
        socket.setTimeout(10_000, () => socket.destroy());
        socket.once('data', (primero) => {
            socket.setTimeout(0);
            socket.pause();
            socket.unshift(primero);
            (primero[0] === INICIO_TLS ? seguro : simple).emit('connection', socket);
            process.nextTick(() => socket.resume());
        });
        socket.on('error', () => socket.destroy());
    });

    // Al cerrar, cerrar también las conexiones que quedaron abiertas en cada servidor.
    const cerrarOriginal = servidor.close.bind(servidor);
    servidor.close = (alTerminar) => {
        seguro.closeAllConnections();
        simple.closeAllConnections();
        return cerrarOriginal(alTerminar);
    };
    return servidor;
}

module.exports = { crearServidorWeb, PERMITIDAS_SIN_TLS };
