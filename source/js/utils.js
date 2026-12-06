/* =========================================================
   Utilidades compartidas y eventos entre secciones.
   ========================================================= */
const Utils = (() => {
    // Fecha local en formato YYYY-MM-DD (toISOString usaría UTC y podría cambiar el día).
    function fechaLocal(fecha = new Date()) {
        const a = fecha.getFullYear();
        const m = String(fecha.getMonth() + 1).padStart(2, '0');
        const d = String(fecha.getDate()).padStart(2, '0');
        return `${a}-${m}-${d}`;
    }

    function aDate(fecha, hora = '00:00') {
        const [a, m, d] = fecha.split('-').map(Number);
        const [h, min] = hora.split(':').map(Number);
        return new Date(a, m - 1, d, h, min);
    }

    function sumarDias(fecha, dias) {
        const f = aDate(fecha);
        f.setDate(f.getDate() + dias);
        return fechaLocal(f);
    }

    // "13:00" -> "1:00 PM"
    function formatoHora(hora) {
        const [h, min] = hora.split(':').map(Number);
        const sufijo = h >= 12 ? 'PM' : 'AM';
        return `${h % 12 || 12}:${String(min).padStart(2, '0')} ${sufijo}`;
    }

    // "09:00", "10:30" -> "9:00 – 10:30 AM";  "11:30", "13:00" -> "11:30 AM – 1:00 PM"
    function formatoRango(inicio, fin) {
        const a = formatoHora(inicio);
        const b = formatoHora(fin);
        if (a.slice(-2) === b.slice(-2)) return `${a.slice(0, -3)} – ${b}`;
        return `${a} – ${b}`;
    }

    const aMinutos = (hora) => { const [h, m] = hora.split(':').map(Number); return h * 60 + m; };
    const sumarMinutos = (hora, minutos) => {
        const t = aMinutos(hora) + minutos;
        return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    };

    // 90 -> "1 h 30 min"
    function formatoDuracion(minutos) {
        const h = Math.floor(minutos / 60);
        const m = minutos % 60;
        return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ');
    }

    // "2026-11-23" -> "Lunes 23 de noviembre de 2026"
    function formatoFechaLarga(fecha) {
        const texto = aDate(fecha).toLocaleDateString('es-CO', {
            weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
        }).replace(',', '');
        return texto.charAt(0).toUpperCase() + texto.slice(1);
    }

    // "2026-11-23" -> { dia: "23", mes: "nov", semana: "lun" }
    function partesFecha(fecha) {
        const f = aDate(fecha);
        const corto = (opciones) => f.toLocaleDateString('es-CO', opciones).replace('.', '');
        return { dia: String(f.getDate()), mes: corto({ month: 'short' }), semana: corto({ weekday: 'short' }) };
    }

    function yaPaso(fecha, hora) {
        return aDate(fecha, hora) <= new Date();
    }

    /* ---------- Catálogos (vienen del servidor en /config.js) ---------- */

    const { SERVICIOS: servicios, PROFESIONALES: profesionales } = window.SERENA_CONFIG;

    /** Agrega las opciones del catálogo a un <select> (después de su opción vacía). */
    function llenarSelect(idSelect, lista) {
        const select = document.getElementById(idSelect);
        if (!select) return;
        for (const { valor, nombre } of lista) {
            const op = document.createElement('option');
            op.value = valor;
            op.textContent = nombre;
            select.append(op);
        }
    }

    llenarSelect('service', servicios);
    llenarSelect('manager', profesionales);
    const nombre = (lista, valor) => (lista.find((x) => x.valor === valor) || {}).nombre || valor;

    /* ---------- Aviso flotante ---------- */

    const aviso = document.getElementById('toast');
    // Como popover el aviso va en la capa superior, por encima de los diálogos abiertos.
    const usaPopover = typeof aviso.showPopover === 'function';
    let temporizadorAviso;
    function mostrarAviso(mensaje, tipo = 'ok') {
        clearTimeout(temporizadorAviso);
        aviso.textContent = mensaje;
        aviso.className = `toast toast--${tipo}`;
        if (usaPopover) {
            // Volver a abrirlo lo deja encima de un diálogo abierto después.
            if (aviso.matches(':popover-open')) aviso.hidePopover();
            aviso.showPopover();
        }
        requestAnimationFrame(() => requestAnimationFrame(() => aviso.classList.add('is-visible')));
        temporizadorAviso = setTimeout(() => {
            aviso.classList.remove('is-visible');
            if (usaPopover) temporizadorAviso = setTimeout(() => aviso.hidePopover(), 300);
        }, 4000);
    }

    /* ---------- Lista de horas de un <select> ---------- */

    function opcion(valor, texto, deshabilitada = false) {
        const op = document.createElement('option');
        op.value = valor;
        op.textContent = texto;
        op.disabled = deshabilitada;
        return op;
    }

    const { HORAS, MINUTOS_FRANJA } = window.SERENA_CONFIG;

    /**
     * Horas en que puede terminar una cita que empieza a `inicio`: el final de esa franja
     * y de las siguientes mientras sean seguidas (no cruza el almuerzo ni el cierre).
     * Es la misma regla que valida el servidor (server/reservas.js).
     */
    function finesPosibles(inicio) {
        const i = HORAS.indexOf(inicio);
        if (i < 0) return [];
        const fines = [];
        for (let j = i; j < HORAS.length; j++) {
            if (j > i && aMinutos(HORAS[j]) !== aMinutos(HORAS[j - 1]) + MINUTOS_FRANJA) break;
            fines.push(sumarMinutos(HORAS[j], MINUTOS_FRANJA));
        }
        return fines;
    }

    /**
     * Cupos libres de un día: por cada profesional, los tramos seguidos de franjas libres
     * y por venir (sin cruzar el almuerzo) dan un cupo por cada MINUTOS_CUPO completos.
     * `reservas`: las citas del día (sin canceladas).
     */
    function cuposLibres(fecha, reservas) {
        const { MINUTOS_CUPO } = window.SERENA_CONFIG;
        const porCupo = MINUTOS_CUPO / MINUTOS_FRANJA;
        let cupos = 0;
        for (const p of profesionales) {
            const suyas = reservas.filter((r) => r.profesional === p.valor);
            let seguidas = 0;
            HORAS.forEach((hora, i) => {
                const continua = i > 0 && aMinutos(hora) === aMinutos(HORAS[i - 1]) + MINUTOS_FRANJA;
                if (!continua) { cupos += Math.floor(seguidas / porCupo); seguidas = 0; }
                const fin = sumarMinutos(hora, MINUTOS_FRANJA);
                const libre = !yaPaso(fecha, hora) && !seCruza(suyas, hora, fin);
                if (libre) seguidas++;
                else { cupos += Math.floor(seguidas / porCupo); seguidas = 0; }
            });
            cupos += Math.floor(seguidas / porCupo);
        }
        return cupos;
    }

    /** ¿Alguna cita de `ocupadas` ({ hora, horaFin }) se cruza con [inicio, fin)? */
    const seCruza = (ocupadas, inicio, fin) => ocupadas.some((o) => o.hora < fin && o.horaFin > inicio);

    /**
     * Maneja la pareja de <select> "hora de inicio" y "hora de finalización".
     * El inicio muestra las franjas del día (ocupadas y pasadas deshabilitadas);
     * el fin solo ofrece horas que no se cruzan con otra cita de la profesional.
     */
    function selectorHoras(selectInicio, selectFin) {
        let ocupadas = [];
        let consulta = 0; // descarta respuestas viejas si se pide de nuevo antes de que llegue

        function pintarFin(deseada = '') {
            const inicio = selectInicio.value;
            if (!inicio || selectInicio.disabled) {
                selectFin.replaceChildren(opcion('', 'Elige la hora de inicio'));
                selectFin.disabled = true;
                return;
            }
            const opciones = [opcion('', 'Seleccionar hora final')];
            for (const fin of finesPosibles(inicio)) {
                if (seCruza(ocupadas, inicio, fin)) break; // más allá se cruza con otra cita
                const duracion = formatoDuracion(aMinutos(fin) - aMinutos(inicio));
                opciones.push(opcion(fin, `${formatoHora(fin)} (${duracion})`));
            }
            selectFin.replaceChildren(...opciones);
            selectFin.disabled = false;
            selectFin.value = opciones.some((op) => op.value === deseada) ? deseada : '';
        }

        /** Vuelve a consultar las horas ocupadas y llena ambos selects, conservando lo elegido si sigue libre. */
        async function actualizar({ fecha, profesional, inicio = '', fin = '', excluirId = null }) {
            const esta = ++consulta;
            if (!fecha || !profesional) {
                ocupadas = [];
                selectInicio.replaceChildren(opcion('', 'Elige fecha y profesional'));
                selectInicio.disabled = true;
                pintarFin();
                return;
            }

            const respuesta = await ReservasAPI.horasOcupadas(fecha, profesional, excluirId);
            if (esta !== consulta) return;
            ocupadas = respuesta;

            const opciones = [opcion('', 'Seleccionar hora')];
            let libres = 0;
            for (const hora of HORAS) {
                if (seCruza(ocupadas, hora, sumarMinutos(hora, MINUTOS_FRANJA))) {
                    opciones.push(opcion(hora, `${formatoHora(hora)} — ocupada`, true));
                } else if (yaPaso(fecha, hora)) {
                    opciones.push(opcion(hora, `${formatoHora(hora)} — ya pasó`, true));
                } else {
                    opciones.push(opcion(hora, formatoHora(hora)));
                    libres++;
                }
            }
            if (libres === 0) opciones[0].textContent = 'Sin horas disponibles';

            selectInicio.replaceChildren(...opciones);
            selectInicio.disabled = libres === 0;
            selectInicio.value = opciones.some((op) => op.value === inicio && !op.disabled) ? inicio : '';
            pintarFin(fin);
        }

        // Al cambiar el inicio se conserva el fin si sigue siendo válido.
        selectInicio.addEventListener('change', () => pintarFin(selectFin.value));

        return { actualizar };
    }

    /* ---------- Confirmación (segunda confirmación antes de acciones delicadas) ---------- */

    const dialogoConfirmar = document.getElementById('confirm-dialog');
    const confirmarTitulo = document.getElementById('confirm-title');
    const confirmarMensaje = document.getElementById('confirm-message');
    const confirmarSi = document.getElementById('confirm-yes');
    const confirmarNo = document.getElementById('confirm-no');

    /** Muestra un diálogo y resuelve true si la persona confirma. */
    function confirmar({ titulo, mensaje, textoSi = 'Sí, continuar', peligro = false }) {
        confirmarTitulo.textContent = titulo;
        confirmarMensaje.textContent = mensaje;
        confirmarSi.textContent = textoSi;
        confirmarSi.className = peligro ? 'btn btn--danger' : 'btn btn--primary';

        return new Promise((resolver) => {
            const cerrar = (respuesta) => {
                confirmarSi.removeEventListener('click', si);
                confirmarNo.removeEventListener('click', no);
                dialogoConfirmar.removeEventListener('cancel', no);
                dialogoConfirmar.close();
                resolver(respuesta);
            };
            const si = () => cerrar(true);
            const no = (e) => { if (e) e.preventDefault(); cerrar(false); };
            confirmarSi.addEventListener('click', si);
            confirmarNo.addEventListener('click', no);
            dialogoConfirmar.addEventListener('cancel', no); // tecla Esc
            dialogoConfirmar.showModal();
            confirmarNo.focus(); // por seguridad, el foco queda en "No"
        });
    }

    /* ---------- Eventos entre secciones ---------- */
    // 'reservas:cambiaron'  -> hay que volver a pintar los datos
    // 'reserva:prellenar'   -> { fecha, hora, profesional } para el formulario
    // 'reserva:abrir'       -> { id } abre el detalle de una cita
    // 'horario:ir-a'        -> { fecha } para la tarjeta del horario

    function emitir(nombreEvento, detalle) {
        document.dispatchEvent(new CustomEvent(nombreEvento, { detail: detalle }));
    }

    function escuchar(nombreEvento, manejador) {
        document.addEventListener(nombreEvento, (e) => manejador(e.detail || {}));
    }

    /** Crea un elemento con clase y texto (textContent: evita inyectar HTML). */
    function el(etiqueta, clase, texto) {
        const nodo = document.createElement(etiqueta);
        if (clase) nodo.className = clase;
        if (texto !== undefined) nodo.textContent = texto;
        return nodo;
    }

    return {
        fechaLocal, sumarDias, formatoHora, formatoRango, formatoFechaLarga, partesFecha, yaPaso,
        sumarMinutos, profesionales, cuposLibres,
        nombreServicio: (valor) => nombre(servicios, valor),
        nombreProfesional: (valor) => nombre(profesionales, valor),
        selectorHoras, confirmar, mostrarAviso, emitir, escuchar, el,
    };
})();
