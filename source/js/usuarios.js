/* =========================================================
   Cuenta y usuarios:
   - "Cambiar mi contraseña" (clic en el nombre del header), para todos.
   - "Usuarios" (solo administradora): crear, editar nombre y rol,
     poner contraseña nueva, desactivar y reactivar.
   El servidor decide los permisos; aquí solo se ayuda.
   Recibe el usuario de la sesión con el evento 'sesion:lista'.
   ========================================================= */
(() => {
    const { confirmar, mostrarAviso, escuchar, el } = Utils;

    const ROLES = { admin: 'Administradora', recepcionista: 'Recepción' };

    let yo = null; // usuario de la sesión: { usuario, nombre, rol }

    /** Muestra el error del servidor (o uno genérico) en un aviso. */
    function avisarError(error) {
        if (error instanceof ReservasAPI.ErrorReserva) {
            mostrarAviso(error.message, 'error');
        } else {
            console.error(error);
            mostrarAviso('No se pudo completar la acción. Intenta de nuevo.', 'error');
        }
    }

    /** Valida que las dos contraseñas coincidan y tengan el mínimo; usa los mensajes del navegador. */
    function revisarClaves(clave, repetida) {
        clave.setCustomValidity(clave.value.length < 8 ? 'La contraseña debe tener al menos 8 caracteres.' : '');
        repetida.setCustomValidity(clave.value !== repetida.value ? 'Las contraseñas no coinciden.' : '');
    }

    function limpiarAlEscribir(...campos) {
        for (const campo of campos) campo.addEventListener('input', () => campo.setCustomValidity(''));
    }

    /** Evita doble envío mientras el servidor responde. */
    async function conBotonOcupado(formulario, accion) {
        const boton = formulario.querySelector('[type="submit"]');
        boton.disabled = true;
        try {
            await accion();
        } finally {
            boton.disabled = false;
        }
    }

    /* =========================================================
       Cambiar mi contraseña
       ========================================================= */
    const cuenta = {
        dialogo: document.getElementById('account-dialog'),
        form: document.getElementById('account-form'),
        subtitulo: document.getElementById('account-subtitle'),
        usuario: document.getElementById('account-username'),
        actual: document.getElementById('account-current'),
        nueva: document.getElementById('account-new'),
        repetida: document.getElementById('account-repeat'),
    };

    function abrirCuenta() {
        if (!yo) return;
        cuenta.form.reset();
        cuenta.subtitulo.textContent = `${yo.nombre} · ${yo.usuario}`;
        cuenta.usuario.value = yo.usuario;
        cuenta.dialogo.showModal();
        cuenta.actual.focus();
    }

    const cerrarCuenta = () => { cuenta.dialogo.close(); cuenta.form.reset(); };

    limpiarAlEscribir(cuenta.actual, cuenta.nueva, cuenta.repetida);

    cuenta.form.addEventListener('submit', (evento) => {
        evento.preventDefault();
        revisarClaves(cuenta.nueva, cuenta.repetida);
        if (!cuenta.form.reportValidity()) return;
        conBotonOcupado(cuenta.form, async () => {
            try {
                await ReservasAPI.cambiarMiClave(cuenta.actual.value, cuenta.nueva.value);
                cerrarCuenta();
                mostrarAviso('✅ Tu contraseña se cambió con éxito.');
            } catch (error) {
                avisarError(error);
                if (error.codigo === 'DATOS_INVALIDOS' && /actual/i.test(error.message)) {
                    cuenta.actual.select();
                }
            }
        });
    });

    document.getElementById('user-chip').addEventListener('click', abrirCuenta);
    document.getElementById('account-close').addEventListener('click', cerrarCuenta);
    document.getElementById('account-cancel').addEventListener('click', cerrarCuenta);
    cuenta.dialogo.addEventListener('click', (e) => { if (e.target === cuenta.dialogo) cerrarCuenta(); });

    /* =========================================================
       Gestión de usuarios (administradora)
       ========================================================= */
    const dialogo = document.getElementById('users-dialog');
    const titulo = document.getElementById('users-title');
    const subtitulo = document.getElementById('users-subtitle');
    const vistaLista = document.getElementById('users-view');
    const lista = document.getElementById('users-list');

    const formUsuario = document.getElementById('user-form');
    const campos = {
        usuario: document.getElementById('user-login'),
        nombre: document.getElementById('user-fullname'),
        rol: document.getElementById('user-role-select'),
        clave: document.getElementById('user-password'),
        repetida: document.getElementById('user-repeat'),
        grupoClave: document.getElementById('user-password-group'),
        grupoRepetida: document.getElementById('user-repeat-group'),
        nota: document.getElementById('user-form-note'),
        guardar: document.getElementById('user-save'),
    };

    const formClave = document.getElementById('user-reset-form');
    const claveNueva = document.getElementById('reset-password');
    const claveRepetida = document.getElementById('reset-repeat');

    let usuarios = [];
    let editando = null; // usuario que se edita o al que se le cambia la contraseña (null = nuevo)

    const esYo = (u) => yo && u.usuario.toLowerCase() === yo.usuario.toLowerCase();

    function mostrarVista(vista, textoTitulo, textoSubtitulo) {
        vistaLista.hidden = vista !== vistaLista;
        formUsuario.hidden = vista !== formUsuario;
        formClave.hidden = vista !== formClave;
        titulo.textContent = textoTitulo;
        subtitulo.textContent = textoSubtitulo;
    }

    function filaUsuario(u) {
        const item = el('li', `user-row${u.activo ? '' : ' user-row--inactive'}`);

        const avatar = el('div', 'user-avatar', (u.nombre.trim()[0] || '?').toUpperCase());
        avatar.setAttribute('aria-hidden', 'true');

        const datos = el('div', 'user-info');
        const nombre = el('strong', 'user-info-name', u.nombre);
        if (esYo(u)) nombre.append(' ', el('span', 'user-tag', 'Tú'));
        if (!u.activo) nombre.append(' ', el('span', 'user-tag user-tag--off', 'Desactivado'));
        datos.append(nombre, el('span', 'user-info-meta', `${u.usuario} · ${ROLES[u.rol] || u.rol}`));

        const acciones = el('div', 'user-actions');
        const boton = (texto, clase, alHacerClic) => {
            const b = el('button', `btn btn--small${clase ? ` ${clase}` : ''}`, texto);
            b.type = 'button';
            b.addEventListener('click', alHacerClic);
            acciones.append(b);
        };
        boton('Editar', '', () => abrirFormulario(u));
        // Sobre sí misma: la contraseña se cambia en "Mi contraseña" y no se puede desactivar.
        if (!esYo(u)) {
            if (u.activo) boton('Contraseña', '', () => abrirCambioClave(u));
            if (u.activo) boton('Desactivar', 'btn--danger-outline', () => cambiarActivo(u, false));
            else boton('Reactivar', 'btn--primary', () => cambiarActivo(u, true));
        }

        item.append(avatar, datos, acciones);
        return item;
    }

    function pintarLista() {
        if (usuarios.length === 0) {
            lista.replaceChildren(el('li', 'user-empty', 'No hay usuarios.'));
            return;
        }
        lista.replaceChildren(...usuarios.map(filaUsuario));
    }

    async function cargarUsuarios() {
        usuarios = await ReservasAPI.listarUsuarios();
        pintarLista();
    }

    async function abrirGestion() {
        try {
            await cargarUsuarios();
        } catch (error) {
            avisarError(error);
            return;
        }
        mostrarVista(vistaLista, 'Usuarios', 'Quién puede ingresar al sistema');
        if (!dialogo.open) dialogo.showModal();
    }

    const volverALista = () => {
        editando = null;
        formUsuario.reset();
        formClave.reset();
        mostrarVista(vistaLista, 'Usuarios', 'Quién puede ingresar al sistema');
    };

    function cerrarGestion() {
        dialogo.close();
        volverALista();
    }

    /* ---------- Crear / editar ---------- */

    function abrirFormulario(usuario = null) {
        editando = usuario;
        formUsuario.reset();
        const nuevo = usuario === null;

        campos.usuario.disabled = !nuevo; // el nombre de usuario no se cambia
        campos.usuario.value = nuevo ? '' : usuario.usuario;
        campos.nombre.value = nuevo ? '' : usuario.nombre;
        campos.rol.value = nuevo ? 'recepcionista' : usuario.rol;
        // Nadie se cambia su propio rol (el servidor también lo impide).
        campos.rol.disabled = !nuevo && esYo(usuario);

        for (const grupo of [campos.grupoClave, campos.grupoRepetida]) grupo.hidden = !nuevo;
        campos.clave.disabled = !nuevo;
        campos.repetida.disabled = !nuevo;

        campos.nota.textContent = !nuevo && esYo(usuario)
            ? 'No puedes cambiar tu propio rol: pídeselo a otra administradora.'
            : '';
        campos.nota.hidden = !campos.nota.textContent;

        campos.guardar.textContent = nuevo ? 'Crear usuario' : 'Guardar cambios';
        mostrarVista(formUsuario, nuevo ? 'Nuevo usuario' : 'Editar usuario', nuevo
            ? 'Entrega la contraseña a la persona en privado'
            : `${usuario.nombre} · ${usuario.usuario}`);
        (nuevo ? campos.usuario : campos.nombre).focus();
    }

    limpiarAlEscribir(campos.usuario, campos.nombre, campos.clave, campos.repetida);

    formUsuario.addEventListener('submit', (evento) => {
        evento.preventDefault();
        const nuevo = editando === null;
        campos.nombre.setCustomValidity(campos.nombre.value.trim().length < 2 ? 'Escribe el nombre de la persona.' : '');
        if (nuevo) revisarClaves(campos.clave, campos.repetida);
        if (!formUsuario.reportValidity()) return;

        conBotonOcupado(formUsuario, async () => {
            try {
                if (nuevo) {
                    const creado = await ReservasAPI.crearUsuario({
                        usuario: campos.usuario.value.trim(),
                        nombre: campos.nombre.value,
                        rol: campos.rol.value,
                        clave: campos.clave.value,
                    });
                    mostrarAviso(`✅ Usuario "${creado.usuario}" creado con éxito.`);
                } else {
                    const cambios = { nombre: campos.nombre.value };
                    if (!esYo(editando)) cambios.rol = campos.rol.value;
                    const actualizado = await ReservasAPI.actualizarUsuario(editando.id, cambios);
                    mostrarAviso('✅ Usuario actualizado.');
                    // Si cambió su propio nombre, actualizar el header.
                    if (esYo(actualizado)) {
                        yo = { ...yo, nombre: actualizado.nombre };
                        document.getElementById('user-name').textContent = actualizado.nombre;
                    }
                }
                await cargarUsuarios();
                volverALista();
            } catch (error) {
                avisarError(error);
                if (error.codigo === 'USUARIO_EXISTE') campos.usuario.select();
            }
        });
    });

    /* ---------- Contraseña de otra persona ---------- */

    function abrirCambioClave(usuario) {
        editando = usuario;
        formClave.reset();
        mostrarVista(formClave, 'Nueva contraseña', `${usuario.nombre} · ${usuario.usuario}`);
        claveNueva.focus();
    }

    limpiarAlEscribir(claveNueva, claveRepetida);

    formClave.addEventListener('submit', (evento) => {
        evento.preventDefault();
        revisarClaves(claveNueva, claveRepetida);
        if (!formClave.reportValidity()) return;
        conBotonOcupado(formClave, async () => {
            try {
                await ReservasAPI.restablecerClave(editando.id, claveNueva.value);
                mostrarAviso(`✅ Contraseña de ${editando.nombre} cambiada con éxito.`);
                volverALista();
            } catch (error) {
                avisarError(error);
            }
        });
    });

    /* ---------- Desactivar / reactivar ---------- */

    async function cambiarActivo(usuario, activo) {
        const ok = await confirmar(activo
            ? {
                titulo: `¿Reactivar a ${usuario.nombre}?`,
                mensaje: `Podrá volver a ingresar con el usuario "${usuario.usuario}" y su contraseña anterior.`,
                textoSi: 'Sí, reactivar',
            }
            : {
                titulo: `¿Desactivar a ${usuario.nombre}?`,
                mensaje: 'No podrá ingresar y se cerrará su sesión de inmediato. Las citas que registró se conservan; puedes reactivarla después.',
                textoSi: 'Sí, desactivar',
                peligro: true,
            });
        if (!ok) return;
        try {
            await ReservasAPI.actualizarUsuario(usuario.id, { activo });
            mostrarAviso(activo ? `✅ ${usuario.nombre} puede volver a ingresar.` : `${usuario.nombre} ya no puede ingresar.`);
            await cargarUsuarios();
        } catch (error) {
            avisarError(error);
        }
    }

    /* ---------- Eventos ---------- */

    document.getElementById('users-btn').addEventListener('click', abrirGestion);
    document.getElementById('users-new').addEventListener('click', () => abrirFormulario(null));
    document.getElementById('user-back').addEventListener('click', volverALista);
    document.getElementById('reset-back').addEventListener('click', volverALista);
    document.getElementById('users-close').addEventListener('click', cerrarGestion);
    dialogo.addEventListener('click', (e) => { if (e.target === dialogo) cerrarGestion(); });
    // Esc cierra el diálogo: dejar la vista de lista lista para la próxima vez.
    // (El evento "close" llega con retraso: no limpiar si ya se reabrió.)
    dialogo.addEventListener('close', () => { if (!dialogo.open) volverALista(); });

    escuchar('sesion:lista', (usuario) => { yo = usuario; });
})();
