/* =========================================================
   Configuración del negocio y del servidor.
   Es la única fuente de horas, servicios y profesionales:
   el navegador la recibe en /config.js.
   ========================================================= */
const path = require('node:path');

// Duración de cada franja del horario, en minutos.
const MINUTOS_FRANJA = 30;

/** Franjas cada `minutos` desde `inicio` hasta `fin` (incluido), como "HH:MM". */
function franjas(inicio, fin, minutos = MINUTOS_FRANJA) {
    const aMin = (hora) => { const [h, m] = hora.split(':').map(Number); return h * 60 + m; };
    const lista = [];
    for (let t = aMin(inicio); t <= aMin(fin); t += minutos) {
        lista.push(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
    }
    return lista;
}

module.exports = {
    MINUTOS_FRANJA,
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
    RUTA_BD: process.env.RUTA_BD || path.join(__dirname, '..', 'data', 'serena.db'),
    CARPETA_WEB: path.join(__dirname, '..', 'source'),

    // Sesiones e intentos de ingreso
    DURACION_SESION_HORAS: 12,
    MAX_INTENTOS_LOGIN: 5,
    BLOQUEO_LOGIN_MINUTOS: 5,
};
