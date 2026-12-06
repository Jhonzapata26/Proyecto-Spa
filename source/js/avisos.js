/* =========================================================
   "Avisos por Telegram" (solo administradora): estado, problemas de envío,
   mensaje de prueba y pausa. Vincular el bot se hace en la consola del
   servidor (npm run telegram); aquí no se maneja el token.
   El botón del header muestra un punto si hay avisos que no se pudieron enviar.
   ========================================================= */
(() => {
    const { fechaLocal, formatoHora, formatoFechaLarga, confirmar, mostrarAviso, escuchar, el } = Utils;

    const boton = document.getElementById('avisos-btn');
    const punto = document.getElementById('avisos-dot');
    const dialogo = document.getElementById('avisos-dialog');
    const insignia = document.getElementById('avisos-status');
    const problema = document.getElementById('avisos-problem');
    const datos = document.getElementById('avisos-data');
    const nota = document.getElementById('avisos-note');
    const acciones = document.getElementById('avisos-actions');
    const botonPausa = document.getElementById('avisos-pause');
    const botonPrueba = document.getElementById('avisos-test');

    let esAdmin = false;
    let estado = null;

    function avisarError(error) {
        if (error instanceof ReservasAPI.ErrorReserva) {
            mostrarAviso(error.message, 'error');
        } else {
            console.error(error);
            mostrarAviso('No se pudo completar la acción. Intenta de nuevo.', 'error');
        }
    }

    /** Milisegundos -> "hoy, 8:00 AM" o "lunes 7 de diciembre, 8:00 AM". */
    function cuando(ms) {
        const f = new Date(ms);
        const hora = formatoHora(`${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')}`);
        const dia = fechaLocal(f);
        return `${dia === fechaLocal() ? 'hoy' : formatoFechaLarga(dia)}, ${hora}`;
    }

    function pintarPunto() {
        const hayProblema = Boolean(estado && estado.activo && estado.sinEnviar > 0);
        punto.hidden = !hayProblema;
        boton.title = hayProblema ? 'Avisos por Telegram: hay avisos sin enviar' : 'Avisos por Telegram';
    }

    function fila(termino, ...valores) {
        const dd = el('dd');
        for (const v of valores) dd.append(typeof v === 'string' ? el('span', 'avisos-recibe', v) : v);
        datos.append(el('dt', null, termino), dd);
    }

    function pintar() {
        pintarPunto();
        datos.replaceChildren();

        if (!estado.configurado) {
            insignia.textContent = 'Sin configurar';
            insignia.className = 'status-badge';
            problema.hidden = true;
            acciones.hidden = true;
            nota.textContent = 'Todavía no están activados. En el equipo donde corre Serena, abre ' +
                `${estado.comandoConfigurar} y sigue los pasos para vincular tu Telegram.`;
            nota.hidden = false;
            return;
        }

        insignia.textContent = estado.pausado ? 'En pausa' : 'Activos';
        insignia.className = `status-badge ${estado.pausado ? 'status-badge--pausa' : 'status-badge--ok'}`;

        problema.hidden = !(estado.activo && estado.sinEnviar > 0);
        if (!problema.hidden) {
            problema.textContent = `⚠️ ${estado.sinEnviar === 1 ? 'Hay 1 aviso' : `Hay ${estado.sinEnviar} avisos`} sin enviar` +
                (estado.ultimoError ? ` (${estado.ultimoError})` : '') +
                '. Serena los reintenta sola; revisa el internet del equipo donde corre Serena.';
        }

        const conRecordatorio = estado.destinatarios.some((d) => d.profesional);
        fila('Le llegan a', ...estado.destinatarios.map((d) => d.nombre));
        fila('Qué recibe',
            `Agenda del día a las ${formatoHora(estado.horaAgenda)}`,
            'Citas nuevas, reagendadas y canceladas',
            ...(conRecordatorio ? [`Recordatorio ${estado.minutosRecordatorio} min antes de sus citas`] : []));
        if (estado.bot) fila('Bot', `@${estado.bot}`);
        fila('Último aviso', estado.ultimoEnvio ? cuando(estado.ultimoEnvio) : 'Todavía ninguno');

        nota.textContent = estado.pausado
            ? 'En pausa no llega nada: ni la agenda, ni los cambios, ni los recordatorios.'
            : '';
        nota.hidden = !nota.textContent;

        acciones.hidden = false;
        botonPausa.textContent = estado.pausado ? '▶ Reanudar avisos' : '⏸ Pausar avisos';
        botonPausa.className = estado.pausado ? 'btn btn--primary' : 'btn';
        botonPrueba.hidden = estado.pausado;
    }

    async function cargar() {
        estado = await ReservasAPI.estadoAvisos();
        if (dialogo.open) pintar();
        else pintarPunto();
    }

    async function abrir() {
        try {
            estado = await ReservasAPI.estadoAvisos();
        } catch (error) {
            avisarError(error);
            return;
        }
        pintar();
        if (!dialogo.open) dialogo.showModal();
    }

    async function conBoton(b, accion) {
        b.disabled = true;
        try {
            await accion();
        } catch (error) {
            avisarError(error);
        } finally {
            b.disabled = false;
        }
    }

    botonPrueba.addEventListener('click', () => conBoton(botonPrueba, async () => {
        await ReservasAPI.probarAvisos();
        mostrarAviso('✅ Mensaje de prueba enviado. Revisa Telegram.');
    }));

    botonPausa.addEventListener('click', () => conBoton(botonPausa, async () => {
        const pausar = !estado.pausado;
        if (pausar) {
            const ok = await confirmar({
                titulo: '¿Pausar los avisos?',
                mensaje: 'No llegará la agenda del día, ni los cambios, ni los recordatorios hasta que los reanudes. ' +
                    'Los avisos que estaban por enviarse se descartan.',
                textoSi: 'Sí, pausar',
            });
            if (!ok) return;
        }
        estado = await ReservasAPI.pausarAvisos(pausar);
        pintar();
        mostrarAviso(pausar ? 'Avisos en pausa.' : '✅ Avisos reanudados.');
    }));

    boton.addEventListener('click', abrir);
    document.getElementById('avisos-close').addEventListener('click', () => dialogo.close());
    dialogo.addEventListener('click', (e) => { if (e.target === dialogo) dialogo.close(); });

    escuchar('sesion:lista', (usuario) => {
        esAdmin = usuario.rol === 'admin';
        if (esAdmin) cargar().catch(() => {}); // si falla, no molestar: es solo el punto del botón
    });
    // Con el refresco automático (cada 5 min) también se revisa si hay avisos sin enviar.
    escuchar('reservas:cambiaron', () => { if (esAdmin) cargar().catch(() => {}); });
})();
