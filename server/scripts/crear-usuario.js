/* =========================================================
   Crea un usuario desde la consola:  npm run crear-usuario
   Con --si-no-hay solo pregunta si todavía no existe ningún usuario
   (lo usa «Iniciar Serena.cmd» la primera vez).
   ========================================================= */
const { abrir, avisarClaveNueva } = require('../db');
const { comando } = require('../comandos');
const { crearServicioAuth, ROLES } = require('../auth');
const { crearConsola } = require('./consola');

(async () => {
    let db;
    try {
        db = abrir();
    } catch (error) {
        console.error(`\n❌ ${error.message}\n`);
        process.exitCode = 1;
        return;
    }
    const auth = crearServicioAuth(db);
    const primero = !auth.hayUsuarios();
    if (process.argv.includes('--si-no-hay') && !primero) {
        db.close();
        return;
    }
    avisarClaveNueva(db);
    const consola = crearConsola();

    console.log('\n🌸 Crear usuario de Serena\n');
    if (primero) console.log('Es el primer usuario: se recomienda que sea administradora (admin).\n');

    // Hasta que exista el primer usuario no tiene sentido seguir: se vuelve a preguntar.
    const intentos = primero ? 3 : 1;

    try {
        for (let intento = 1; intento <= intentos; intento++) {
            try {
                const usuario = await consola.preguntar('Usuario (para ingresar, sin espacios): ');
                const nombre = await consola.preguntar('Nombre de la persona: ');
                const rol = (await consola.preguntar(`Rol (${ROLES.join(' / ')}) [${primero ? 'admin' : 'recepcionista'}]: `))
                    || (primero ? 'admin' : 'recepcionista');
                const clave = await consola.pedirClave();

                auth.crearUsuario({ usuario, nombre, rol, clave });
                console.log(`\n✅ Usuario "${usuario}" creado con rol ${rol}.`);
                console.log(`   Si olvidas la contraseña:  ${comando('cambiar-clave')}\n`);
                process.exitCode = 0;
                break;
            } catch (error) {
                console.error(`\n❌ ${error.message}\n`);
                process.exitCode = 1;
                if (/Se cerró la entrada/.test(error.message)) break;
                if (intento < intentos) console.log('Intentemos de nuevo.\n');
            }
        }
    } finally {
        consola.cerrar();
        db.close();
    }
})();
