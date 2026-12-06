/* =========================================================
   Configuración del negocio y del servidor.
   Es la única fuente de horas, servicios y profesionales:
   el navegador la recibe en /config.js.
   ========================================================= */
const os = require('node:os');
const path = require('node:path');

// Duración de cada franja del horario, en minutos.
const MINUTOS_FRANJA = 30;
// Duración de un cupo (lo que dura una cita típica), en minutos: para contar cupos libres.
const MINUTOS_CUPO = 90;

/** Franjas cada `minutos` desde `inicio` hasta `fin` (incluido), como "HH:MM". */
function franjas(inicio, fin, minutos = MINUTOS_FRANJA) {
    const aMin = (hora) => { const [h, m] = hora.split(':').map(Number); return h * 60 + m; };
    const lista = [];
    for (let t = aMin(inicio); t <= aMin(fin); t += minutos) {
        lista.push(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
    }
    return lista;
}

const SOLO_ESTE_EQUIPO = ['127.0.0.1', 'localhost', '::1'];

/** true si el servidor debe usar HTTPS según HOST y HTTPS. */
function usaHttps({ HOST, HTTPS }) {
    if (HTTPS === '1') return true;
    if (HTTPS === '0') return false;
    return !SOLO_ESTE_EQUIPO.includes(HOST);
}

module.exports = {
    usaHttps,
    MINUTOS_FRANJA,
    MINUTOS_CUPO,
    // Horas de inicio posibles, cada media hora: 9:00 AM a 6:00 PM, sin 12:00 ni 12:30 (almuerzo).
    // Una cita termina al final de una franja (máximo 6:30 PM) y no puede cruzar el almuerzo.
    HORAS: [...franjas('09:00', '11:30'), ...franjas('13:00', '18:00')],

    SERVICIOS: [
        { valor: 'manicure', nombre: 'Manicure' },
        { valor: 'pedicure', nombre: 'Pedicure' },
        { valor: 'manicure-pedicure', nombre: 'Manicure & Pedicure' },
        { valor: 'pestanas', nombre: 'Pestañas' },
        { valor: 'masaje', nombre: 'Masaje' },
        { valor: 'facial', nombre: 'Limpieza facial' },
        { valor: 'depilacion', nombre: 'Depilación' },
        { valor: 'maquillaje', nombre: 'Maquillaje' },
        { valor: 'micro', nombre: 'Micropigmentación' },
    ],

    PROFESIONALES: [
        { valor: 'ximena', nombre: 'Ximena' },
        { valor: 'maria', nombre: 'María' },
    ],

    // Servidor
    PUERTO: Number(process.env.PORT) || 3000,
    // Solo este equipo por defecto. Con HOST=0.0.0.0 se abre a la red local (celulares).
    HOST: process.env.HOST || '127.0.0.1',
    // HTTPS: 'auto' (por defecto) lo activa cuando HOST no es solo este equipo; '1' siempre; '0' nunca.
    HTTPS: process.env.HTTPS || 'auto',
    // Certificados de HTTPS (autoridad local y del servidor). Junto a la clave de cifrado, fuera del proyecto.
    CARPETA_CERTIFICADOS: process.env.RUTA_CERTIFICADOS || path.join(os.homedir(), '.serena', 'certificados'),
    RUTA_BD: process.env.RUTA_BD || path.join(__dirname, '..', 'data', 'serena.db'),
    CARPETA_WEB: path.join(__dirname, '..', 'source'),

    // Cifrado en reposo: la clave vive fuera de la carpeta del proyecto y de los respaldos.
    RUTA_CLAVE: process.env.RUTA_CLAVE || path.join(os.homedir(), '.serena', 'serena.key'),

    // Respaldos automáticos (cifrados). Conviene apuntar RUTA_RESPALDOS a otro disco, USB o carpeta en la nube.
    CARPETA_RESPALDOS: process.env.RUTA_RESPALDOS || path.join(__dirname, '..', 'data', 'respaldos'),
    RESPALDO_CADA_HORAS: 4,
    RESPALDOS_A_CONSERVAR: 90,

    // Avisos por Telegram (se activan con `npm run telegram`; el token y el chat se guardan cifrados en la BD).
    // Agenda del día a esta hora, recordatorio estos minutos antes de cada cita de la profesional vinculada.
    HORA_AGENDA_DIARIA: '08:00',
    MINUTOS_RECORDATORIO: 15,
    // Cada cuánto se revisa la cola de avisos y se reintenta si no hubo internet.
    REVISAR_AVISOS_SEGUNDOS: 60,

    // Sesiones e intentos de ingreso
    DURACION_SESION_HORAS: 12,
    MAX_INTENTOS_LOGIN: 5,
    BLOQUEO_LOGIN_MINUTOS: 5,
};
