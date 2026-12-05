/* =========================================================
   Recupera la base de datos desde un respaldo:  npm run restaurar
   - El servidor debe estar apagado.
   - La base actual no se borra: queda renombrada como "serena.db.antes-de-restaurar-<fecha>".
   - Necesita la clave de cifrado (RUTA_CLAVE) con la que se hicieron los respaldos.
   ========================================================= */
const config = require('../config');
const { cargarClave, crearCifrador } = require('../cifrado');
const { listarRespaldos, restaurarRespaldo } = require('../respaldos');
const { crearConsola } = require('./consola');
const { comando } = require('../comandos');

/** true si hay un servidor de Serena respondiendo en el puerto configurado. */
async function servidorEncendido() {
    try {
        // Con HTTPS la respuesta es una redirección: cualquier respuesta indica que está encendido.
        await fetch(`http://127.0.0.1:${config.PUERTO}/config.js`, { redirect: 'manual', signal: AbortSignal.timeout(1500) });
        return true;
    } catch {
        return false;
    }
}

(async () => {
    const consola = crearConsola();
    console.log('\n🌸 Restaurar la base de datos de Serena desde un respaldo\n');

    try {
        if (await servidorEncendido()) {
            throw new Error('El servidor está encendido. Ciérralo (cierra su ventana o Ctrl+C) y vuelve a intentarlo.');
        }

        const { clave } = cargarClave(config.RUTA_CLAVE, { crearSiFalta: false });
        const cifrador = crearCifrador(clave);

        const respaldos = listarRespaldos();
        if (respaldos.length === 0) throw new Error(`No hay respaldos en ${config.CARPETA_RESPALDOS}`);

        const mostrar = respaldos.slice(0, 20);
        console.log(`Respaldos en ${config.CARPETA_RESPALDOS} (más recientes primero):`);
        mostrar.forEach((r, i) => {
            const fecha = r.fecha.toLocaleString('es-CO', { dateStyle: 'full', timeStyle: 'short' });
            console.log(`   ${String(i + 1).padStart(2)}. ${fecha}  (${Math.ceil(r.tamano / 1024)} KB)`);
        });
        if (respaldos.length > mostrar.length) console.log(`   … y ${respaldos.length - mostrar.length} más antiguos.`);
        console.log('');

        const numero = Number(await consola.preguntar('Número del respaldo a restaurar [1]: ') || '1');
        const elegido = mostrar[numero - 1];
        if (!Number.isInteger(numero) || !elegido) throw new Error('Ese número no está en la lista.');

        console.log('\nSe reemplazará la base de datos actual por ese respaldo.');
        console.log('Las citas registradas después de ese momento no estarán (la base actual se guarda aparte).');
        const confirmacion = await consola.preguntar('Escribe RESTAURAR para continuar: ');
        if (confirmacion !== 'RESTAURAR') throw new Error('Cancelado. No se cambió nada.');

        const anterior = restaurarRespaldo(elegido.ruta, { cifrador });
        console.log(`\n✅ Base de datos restaurada. Ya puedes encender el servidor con:  ${comando('start')}`);
        if (anterior) console.log(`   La base anterior quedó guardada como: ${anterior}`);
        console.log('');
        process.exitCode = 0;
    } catch (error) {
        console.error(`\n❌ ${error.message}\n`);
        process.exitCode = 1;
    } finally {
        consola.cerrar();
    }
})();
