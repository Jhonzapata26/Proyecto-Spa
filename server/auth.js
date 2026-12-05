/* =========================================================
   Usuarios, contraseñas y sesiones.
   - Contraseñas con scrypt + sal (nunca se guardan en texto plano).
   - Sesión: token aleatorio en cookie HttpOnly; en la base de datos
     solo se guarda su hash.
   ========================================================= */
const crypto = require('node:crypto');
const { DURACION_SESION_HORAS, MAX_INTENTOS_LOGIN, BLOQUEO_LOGIN_MINUTOS } = require('./config');
const { ErrorApp } = require('./errores');
const { transaccion } = require('./db');

const COOKIE = 'serena_sesion';
const ROLES = ['admin', 'recepcionista'];

/* ---------- Contraseñas ---------- */

function hashClave(clave) {
    const sal = crypto.randomBytes(16);
    const hash = crypto.scryptSync(clave, sal, 64);
    return `scrypt$${sal.toString('hex')}$${hash.toString('hex')}`;
}

function verificarClave(clave, guardado) {
    const [algoritmo, salHex, hashHex] = String(guardado).split('$');
    if (algoritmo !== 'scrypt' || !salHex || !hashHex) return false;
    const esperado = Buffer.from(hashHex, 'hex');
    const calculado = crypto.scryptSync(String(clave), Buffer.from(salHex, 'hex'), esperado.length);
    return crypto.timingSafeEqual(esperado, calculado);
}

// Se usa para que "usuario no existe" tarde lo mismo que "clave incorrecta".
const HASH_FALSO = hashClave(crypto.randomBytes(16).toString('hex'));

const sha256 = (texto) => crypto.createHash('sha256').update(texto).digest('hex');

/* ---------- Cookies ---------- */

function leerCookie(req, nombre) {
    const cabecera = req.headers.cookie || '';
    for (const parte of cabecera.split(';')) {
        const [clave, ...valor] = parte.trim().split('=');
        if (clave === nombre) return decodeURIComponent(valor.join('='));
    }
    return null;
}

function opcionesCookie(req, maxAgeSegundos) {
    const partes = [`Path=/`, 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSegundos}`];
    if (req.secure) partes.push('Secure');
    return partes.join('; ');
}

/* ---------- Servicio de usuarios y sesiones ---------- */

const invalido = (mensaje) => new ErrorApp(400, 'DATOS_INVALIDOS', mensaje);

function validarClave(clave) {
    const texto = String(clave ?? '');
    if (texto.length < 8) throw invalido('La contraseña debe tener al menos 8 caracteres.');
    if (texto.length > 200) throw invalido('La contraseña es demasiado larga.');
    return texto;
}

function validarNombre(nombre) {
    const texto = String(nombre ?? '').trim().replace(/\s+/g, ' ');
    if (texto.length < 2 || texto.length > 60) throw invalido('El nombre de la persona debe tener entre 2 y 60 letras.');
    return texto;
}

function validarRol(rol) {
    if (!ROLES.includes(rol)) throw invalido(`El rol debe ser: ${ROLES.join(' o ')}.`);
    return rol;
}

/** Fila de la base de datos -> objeto que usa el navegador (sin el hash de la contraseña). */
function aUsuario(fila) {
    return {
        id: fila.id,
        usuario: fila.usuario,
        nombre: fila.nombre,
        rol: fila.rol,
        activo: Boolean(fila.activo),
        creadoEn: fila.creado_en,
    };
}

function crearServicioAuth(db) {
    const consultas = {
        usuarioPorNombre: db.prepare('SELECT * FROM usuarios WHERE usuario = ?'),
        usuarioPorId: db.prepare('SELECT * FROM usuarios WHERE id = ?'),
        todosLosUsuarios: db.prepare('SELECT * FROM usuarios ORDER BY activo DESC, nombre COLLATE NOCASE'),
        actualizarUsuario: db.prepare('UPDATE usuarios SET nombre = ?, rol = ?, activo = ? WHERE id = ?'),
        otrasAdminsActivas: db.prepare(`
            SELECT COUNT(*) AS total FROM usuarios WHERE rol = 'admin' AND activo = 1 AND id <> ?`),
        borrarOtrasSesiones: db.prepare('DELETE FROM sesiones WHERE usuario_id = ? AND token_hash <> ?'),
        contarUsuarios: db.prepare('SELECT COUNT(*) AS total FROM usuarios'),
        insertarUsuario: db.prepare(`
            INSERT INTO usuarios (usuario, nombre, rol, clave_hash) VALUES (?, ?, ?, ?)`),
        insertarSesion: db.prepare('INSERT INTO sesiones (token_hash, usuario_id, expira_en) VALUES (?, ?, ?)'),
        sesion: db.prepare(`
            SELECT u.id, u.usuario, u.nombre, u.rol
            FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
            WHERE s.token_hash = ? AND s.expira_en > ? AND u.activo = 1`),
        borrarSesion: db.prepare('DELETE FROM sesiones WHERE token_hash = ?'),
        borrarSesionesDe: db.prepare('DELETE FROM sesiones WHERE usuario_id = ?'),
        listarUsuarios: db.prepare('SELECT usuario, nombre, rol FROM usuarios WHERE activo = 1 ORDER BY usuario'),
        cambiarClave: db.prepare('UPDATE usuarios SET clave_hash = ? WHERE id = ?'),
        limpiarVencidas: db.prepare('DELETE FROM sesiones WHERE expira_en <= ?'),
    };

    // Intentos fallidos por IP (en memoria): frena a quien prueba contraseñas.
    const intentos = new Map();

    function revisarBloqueo(ip) {
        const registro = intentos.get(ip);
        if (registro && registro.bloqueadoHasta > Date.now()) {
            const minutos = Math.ceil((registro.bloqueadoHasta - Date.now()) / 60000);
            throw new ErrorApp(429, 'DEMASIADOS_INTENTOS',
                `Demasiados intentos fallidos. Espera ${minutos} minuto${minutos === 1 ? '' : 's'} e intenta de nuevo.`);
        }
    }

    function registrarFallo(ip) {
        const registro = intentos.get(ip) || { fallos: 0, bloqueadoHasta: 0 };
        registro.fallos++;
        if (registro.fallos >= MAX_INTENTOS_LOGIN) {
            registro.fallos = 0;
            registro.bloqueadoHasta = Date.now() + BLOQUEO_LOGIN_MINUTOS * 60000;
        }
        intentos.set(ip, registro);
    }

    const servicio = {
        /** Crea un usuario y lo devuelve. */
        crearUsuario({ usuario, nombre, rol, clave }) {
            usuario = String(usuario ?? '').trim();
            if (!/^[a-zA-Z0-9._-]{3,30}$/.test(usuario)) {
                throw invalido('El usuario debe tener de 3 a 30 letras, números, punto o guion, sin espacios.');
            }
            nombre = validarNombre(nombre);
            validarRol(rol);
            clave = validarClave(clave);
            if (consultas.usuarioPorNombre.get(usuario)) {
                throw new ErrorApp(409, 'USUARIO_EXISTE', 'Ya existe un usuario con ese nombre.');
            }
            const { lastInsertRowid } = consultas.insertarUsuario.run(usuario, nombre, rol, hashClave(clave));
            return aUsuario(consultas.usuarioPorId.get(lastInsertRowid));
        },

        /** Todos los usuarios, activos primero (para la administradora). */
        listarTodos() {
            return consultas.todosLosUsuarios.all().map(aUsuario);
        },

        /**
         * Cambia nombre, rol o si está activo. `actorId` es quien hace el cambio:
         * nadie se quita a sí mismo el acceso ni el rol, y siempre queda una administradora activa.
         */
        actualizarUsuario(id, cambios, actorId) {
            return transaccion(db, () => {
                const fila = consultas.usuarioPorId.get(Number(id));
                if (!fila) throw new ErrorApp(404, 'NO_EXISTE', 'El usuario ya no existe.');

                const nombre = cambios.nombre === undefined ? fila.nombre : validarNombre(cambios.nombre);
                const rol = cambios.rol === undefined ? fila.rol : validarRol(cambios.rol);
                if (cambios.activo !== undefined && typeof cambios.activo !== 'boolean') {
                    throw invalido('El estado del usuario no es válido.');
                }
                const activo = cambios.activo === undefined ? Boolean(fila.activo) : cambios.activo;

                if (fila.id === actorId && (!activo || rol !== fila.rol)) {
                    throw new ErrorApp(409, 'NO_EDITABLE', 'No puedes desactivar tu propio usuario ni cambiar tu rol.');
                }
                const eraAdminActiva = fila.rol === 'admin' && fila.activo;
                if (eraAdminActiva && !(rol === 'admin' && activo) && consultas.otrasAdminsActivas.get(fila.id).total === 0) {
                    throw new ErrorApp(409, 'NO_EDITABLE', 'Debe quedar al menos una administradora activa.');
                }

                consultas.actualizarUsuario.run(nombre, rol, activo ? 1 : 0, fila.id);
                if (!activo) consultas.borrarSesionesDe.run(fila.id); // sale de inmediato
                return aUsuario(consultas.usuarioPorId.get(fila.id));
            });
        },

        /** La administradora le pone una contraseña nueva a otra persona (cierra sus sesiones). */
        restablecerClave(id, clave, actorId) {
            const fila = consultas.usuarioPorId.get(Number(id));
            if (!fila) throw new ErrorApp(404, 'NO_EXISTE', 'El usuario ya no existe.');
            if (fila.id === actorId) {
                throw new ErrorApp(409, 'NO_EDITABLE', 'Para tu propia contraseña usa "Cambiar mi contraseña".');
            }
            consultas.cambiarClave.run(hashClave(validarClave(clave)), fila.id);
            consultas.borrarSesionesDe.run(fila.id);
        },

        /**
         * Cada persona cambia su contraseña dando la actual. Las demás sesiones
         * de ese usuario se cierran; la actual (`token`) sigue abierta.
         */
        cambiarMiClave(usuarioId, { claveActual, claveNueva }, token, ip) {
            revisarBloqueo(ip);
            const fila = consultas.usuarioPorId.get(usuarioId);
            if (!fila || !verificarClave(String(claveActual ?? ''), fila.clave_hash)) {
                registrarFallo(ip);
                throw invalido('La contraseña actual no es correcta.');
            }
            const nueva = validarClave(claveNueva);
            if (nueva === String(claveActual)) throw invalido('La nueva contraseña debe ser distinta de la actual.');
            consultas.cambiarClave.run(hashClave(nueva), fila.id);
            consultas.borrarOtrasSesiones.run(fila.id, sha256(String(token)));
        },

        listarUsuarios() {
            return consultas.listarUsuarios.all();
        },

        /** Cambia la contraseña y cierra las sesiones abiertas de ese usuario. */
        cambiarClave(usuario, clave) {
            const fila = consultas.usuarioPorNombre.get(String(usuario || '').trim());
            if (!fila) throw new ErrorApp(404, 'NO_EXISTE', `No existe el usuario "${usuario}".`);
            consultas.cambiarClave.run(hashClave(validarClave(clave)), fila.id);
            consultas.borrarSesionesDe.run(fila.id);
        },

        hayUsuarios() {
            return consultas.contarUsuarios.get().total > 0;
        },

        /** Verifica usuario y contraseña; devuelve { token, usuario }. */
        iniciarSesion(usuario, clave, ip) {
            revisarBloqueo(ip);
            const fila = consultas.usuarioPorNombre.get(String(usuario || '').trim());
            const valida = verificarClave(String(clave || ''), fila ? fila.clave_hash : HASH_FALSO);

            if (!fila || !valida || !fila.activo) {
                registrarFallo(ip);
                throw new ErrorApp(401, 'CREDENCIALES', 'Usuario o contraseña incorrectos.');
            }
            intentos.delete(ip);

            const ahora = Date.now();
            consultas.limpiarVencidas.run(ahora);
            const token = crypto.randomBytes(32).toString('base64url');
            consultas.insertarSesion.run(sha256(token), fila.id, ahora + DURACION_SESION_HORAS * 3600000);
            return { token, usuario: { usuario: fila.usuario, nombre: fila.nombre, rol: fila.rol } };
        },

        cerrarSesion(token) {
            if (token) consultas.borrarSesion.run(sha256(token));
        },

        usuarioDeSesion(token) {
            if (!token) return null;
            return consultas.sesion.get(sha256(token), Date.now()) || null;
        },
    };

    /** Middleware de Express: exige sesión iniciada y deja el usuario en req.usuario. */
    servicio.requiereSesion = (req, res, next) => {
        const usuario = servicio.usuarioDeSesion(leerCookie(req, COOKIE));
        if (!usuario) {
            next(new ErrorApp(401, 'SIN_SESION', 'Tu sesión terminó. Vuelve a ingresar.'));
            return;
        }
        req.usuario = usuario;
        next();
    };

    return servicio;
}

/** Exige uno de los roles indicados (usar después de requiereSesion). */
function requiereRol(...roles) {
    return (req, res, next) => {
        if (!req.usuario || !roles.includes(req.usuario.rol)) {
            next(new ErrorApp(403, 'NO_AUTORIZADO', 'Tu usuario no tiene permiso para esta acción.'));
            return;
        }
        next();
    };
}

module.exports = { crearServicioAuth, requiereRol, leerCookie, opcionesCookie, COOKIE, ROLES };
