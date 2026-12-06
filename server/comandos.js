/* =========================================================
   Cómo se llama cada comando en los mensajes de consola.
   En la versión portable (SERENA_PORTABLE=1, la pone app/entorno.cmd)
   no hay npm: se usan los archivos .cmd de doble clic.
   ========================================================= */
const PORTABLE = process.env.SERENA_PORTABLE === '1';

const ARCHIVOS = {
    start: 'Iniciar Serena',
    'crear-usuario': 'Crear usuario',
    'cambiar-clave': 'Cambiar clave',
    respaldar: 'Respaldar ahora',
    restaurar: 'Restaurar respaldo',
    'instalar-certificado': 'Instalar certificado',
    telegram: 'Configurar Telegram',
};

/** comando('restaurar') -> "npm run restaurar" o "«Restaurar respaldo.cmd»" (portable). */
function comando(nombre) {
    if (PORTABLE) return `«${ARCHIVOS[nombre]}.cmd»`;
    return nombre === 'start' ? 'npm start' : `npm run ${nombre}`;
}

module.exports = { PORTABLE, comando };
