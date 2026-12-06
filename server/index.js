/* =========================================================
   Arranque del servidor:  npm start
   Con ABRIR_NAVEGADOR=1 (versión portable) abre la página al estar listo;
   si Serena ya estaba abierta, solo abre el navegador.
   Abierto a la red local (HOST=0.0.0.0) usa HTTPS con certificados propios.
   ========================================================= */
const { exec } = require('node:child_process');
const config = require('./config');
const { prepararCertificados, direccionesLocales } = require('./certificados');
const { crearServidorWeb } = require('./servidor-web');
const { abrir, avisarClaveNueva, ErrorBDDanada } = require('./db');
const { comando } = require('./comandos');
const { ErrorClave } = require('./cifrado');
const { crearApp } = require('./app');
const { crearServicioAuth } = require('./auth');
const { programarRespaldos } = require('./respaldos');
const { crearNotificador } = require('./notificaciones');

let db;
try {
    db = abrir();
} catch (error) {
    if (error instanceof ErrorClave) {
        console.error(`\n❌ ${error.message}\n`);
    } else if (error instanceof ErrorBDDanada || /not a database|malformed/i.test(error.message)) {
        console.error(`\n❌ ${error.message}\n   Recupera el último respaldo con:  ${comando('restaurar')}\n`);
    } else {
        throw error;
    }
    process.exit(1);
}

avisarClaveNueva(db);

// HTTPS en la red local: las contraseñas y los datos de las clientas no viajan en claro por el wifi.
const HTTPS = config.usaHttps(config);
let tls = null;
if (HTTPS) {
    try {
        tls = prepararCertificados({ carpeta: config.CARPETA_CERTIFICADOS, ...direccionesLocales() });
    } catch (error) {
        console.error(`\n❌ No se pudieron preparar los certificados de HTTPS: ${error.message}\n`);
        db.close();
        process.exit(1);
    }
    if (tls.caCreada) {
        console.warn(`\n🔒 Se creó la autoridad de certificación local de Serena: ${tls.rutaCA}\n` +
            '   Instálala en cada celular o equipo que use el sistema para que el navegador no muestre advertencias\n' +
            '   (instrucciones en /certificado.html).\n');
    }
}

const notificador = crearNotificador(db);
const app = crearApp(db, { certificadoCA: tls ? tls.ca : null, notificador });
let detenerAvisos = () => {};
const detenerRespaldos = programarRespaldos(db);

if (!crearServicioAuth(db).hayUsuarios()) {
    console.warn(`\n⚠️  Todavía no hay usuarios. Crea el primero con:  ${comando('crear-usuario')}\n`);
}

const ABRIR_NAVEGADOR = process.env.ABRIR_NAVEGADOR === '1';
const HOST_LOCAL = ['0.0.0.0', '::'].includes(config.HOST) ? 'localhost' : config.HOST;
const url = `${HTTPS ? 'https' : 'http'}://${HOST_LOCAL}:${config.PUERTO}`;

/** Abre la página en el navegador predeterminado (solo Windows). */
function abrirNavegador(direccion = url) {
    if (process.platform === 'win32') exec(`start "" "${direccion}"`);
}

const servidor = crearServidorWeb(app, tls);
servidor.listen(config.PUERTO, config.HOST, () => {
    console.log(`🌸 Serena funcionando en ${url}`);
    if (['0.0.0.0', '::'].includes(config.HOST)) {
        const ips = direccionesLocales().ips.filter((ip) => !['127.0.0.1', '::1'].includes(ip));
        console.log('   Abierto a la red local. Desde el celular entra a:');
        for (const ip of ips) console.log(`      ${HTTPS ? 'https' : 'http'}://${ip}:${config.PUERTO}`);
    }
    if (tls) {
        console.log(`   🔒 HTTPS activo. Huella de la autoridad local (SHA-256):\n      ${tls.huellaCA}`);
        console.log(`   Para quitar la advertencia: en este equipo ${comando('instalar-certificado')};`);
        console.log('   en los celulares, abre /certificado.html.');
    } else if (!['127.0.0.1', 'localhost', '::1'].includes(config.HOST)) {
        console.warn('   ⚠️  HTTPS desactivado (HTTPS=0): las contraseñas viajan sin cifrar por la red.');
    }
    // Los avisos arrancan solo si este es el servidor que quedó encendido (no uno repetido).
    const avisos = notificador.estado();
    if (avisos.configurado) {
        const para = avisos.destinatarios.map((d) => d.nombre).join(', ');
        console.log(avisos.pausado
            ? '   📨 Avisos por Telegram en pausa (se reanudan desde la página, botón Avisos).'
            : `   📨 Avisos por Telegram activos para ${para}.`);
    }
    detenerAvisos = notificador.programar();
    if (ABRIR_NAVEGADOR) {
        console.log('   No cierres esta ventana mientras uses Serena: al cerrarla se apaga el sistema.');
        abrirNavegador();
    }
});

servidor.on('error', (error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    detenerRespaldos();
    db.close();
    if (ABRIR_NAVEGADOR) {
        // Lo más probable: Serena ya estaba abierta en otra ventana.
        // Por http:// funciona tanto si la que está abierta usa HTTPS (redirige) como si no.
        const direccion = `http://localhost:${config.PUERTO}`;
        console.log(`\nSerena ya está funcionando en otra ventana. Abriendo ${direccion} ...`);
        if (['0.0.0.0', '::'].includes(config.HOST)) {
            // La que está abierta puede ser solo para este equipo: los celulares no entrarían.
            console.log('   Si los celulares no pueden entrar, cierra la otra ventana de Serena y vuelve a abrir');
            console.log(`   ${comando('start').replace('Iniciar Serena', 'Iniciar Serena (red local)')}.`);
            setTimeout(() => process.exit(0), 15_000);
        } else {
            setTimeout(() => process.exit(0), 1500);
        }
        abrirNavegador(direccion);
        return;
    }
    console.error(`\n❌ El puerto ${config.PUERTO} está ocupado: Serena ya está encendida en otra ventana` +
        ` (o lo usa otro programa).\n   Ciérrala y vuelve a intentarlo, o usa otro puerto con PORT.\n`);
    process.exit(1);
});

// Cerrar ordenadamente (Ctrl+C) para dejar la base de datos consistente.
function apagar() {
    detenerRespaldos();
    detenerAvisos();
    servidor.close(() => {
        db.close();
        process.exit(0);
    });
}
process.on('SIGINT', apagar);
process.on('SIGTERM', apagar);
