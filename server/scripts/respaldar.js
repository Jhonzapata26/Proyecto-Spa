/* =========================================================
   Hace un respaldo ahora mismo:  npm run respaldar
   (El servidor también respalda solo cada pocas horas.)
   Puede usarse con el servidor encendido.
   ========================================================= */
const { abrir, avisarClaveNueva } = require('../db');
const { crearRespaldo } = require('../respaldos');

let db;
try {
    db = abrir();
    avisarClaveNueva(db);
    const ruta = crearRespaldo(db);
    console.log(`\n💾 Respaldo guardado en: ${ruta}\n`);
} catch (error) {
    console.error(`\n❌ No se pudo hacer el respaldo: ${error.message}\n`);
    process.exitCode = 1;
} finally {
    if (db) db.close();
}
