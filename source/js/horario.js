/* =========================================================
   Tarjeta "Horario del día": una fila por franja (cada media hora)
   y una columna por profesional. Cada cita ocupa las filas de
   su inicio a su fin.
   ========================================================= */
(() => {
    const {
        fechaLocal, sumarDias, formatoHora, formatoRango, formatoFechaLarga, yaPaso,
        sumarMinutos, profesionales, nombreServicio, emitir, escuchar, el,
    } = Utils;
    const { MINUTOS_FRANJA } = window.SERENA_CONFIG;

    const textoFecha = document.getElementById('schedule-date');
    const contador = document.getElementById('schedule-count');
    const encabezado = document.getElementById('schedule-head');
    const lista = document.getElementById('schedule-slots');
    const campoFecha = document.getElementById('schedule-picker');
    const botonAnterior = document.getElementById('schedule-prev');
    const botonSiguiente = document.getElementById('schedule-next');
    const botonHoy = document.getElementById('schedule-today');

    let fechaActual = fechaLocal();
    // Al cambiar de día se lleva la lista a la hora actual; en los refrescos no se mueve.
    let ubicarAlPintar = true;

    // Nombres de las profesionales arriba de cada columna.
    encabezado.style.setProperty('--columnas', profesionales.length);
    lista.style.setProperty('--columnas', profesionales.length);
    encabezado.replaceChildren(
        el('span', 'schedule-head-time'),
        ...profesionales.map((p) => el('span', 'schedule-head-name', p.nombre)),
    );

    /* ---------- Filas de la cuadrícula ---------- */

    // Una fila por franja; donde las franjas no son seguidas (almuerzo) va una fila de pausa.
    const FILAS = [];
    const filaDeHora = new Map();
    ReservasAPI.HORAS.forEach((hora, i, horas) => {
        if (i > 0 && hora !== sumarMinutos(horas[i - 1], MINUTOS_FRANJA)) FILAS.push({ pausa: true });
        FILAS.push({ hora });
        filaDeHora.set(hora, FILAS.length); // filas de la cuadrícula empiezan en 1
    });
    // Todas las franjas con la misma altura mínima, aunque solo las cubran citas largas.
    lista.style.gridTemplateRows = FILAS.map((f) => (f.pausa ? 'auto' : 'minmax(46px, auto)')).join(' ');

    /** Ubica un elemento en la cuadrícula (CSSOM: lo permite la Content-Security-Policy). */
    function ubicar(nodo, fila, columna, filas = 1) {
        nodo.style.gridRow = `${fila} / span ${filas}`;
        nodo.style.gridColumn = String(columna);
        return nodo;
    }

    /* ---------- Bloques ---------- */

    function bloqueReservado(reserva, filas) {
        const atendida = reserva.estado === 'atendida';
        const bloque = el('button', 'time-block-booked' + (atendida ? ' time-block-booked--done' : ''));
        bloque.type = 'button';
        bloque.title = `${reserva.cliente} · ${formatoRango(reserva.hora, reserva.horaFin)} · Ver detalle`;

        const nombre = el('strong', 'booked-name', reserva.cliente);
        if (atendida) nombre.append(el('span', 'booked-tag', '✓'));

        bloque.append(nombre, el('span', 'booked-detail', nombreServicio(reserva.servicio)));
        // Si la cita ocupa más de una franja, hay espacio para mostrar su horario.
        if (filas > 1) bloque.append(el('span', 'booked-time', formatoRango(reserva.hora, reserva.horaFin)));
        bloque.addEventListener('click', () => emitir('reserva:abrir', { id: reserva.id }));
        return bloque;
    }

    function bloqueLibre(fecha, hora, profesional) {
        const bloque = el('button', 'time-block-empty');
        bloque.type = 'button';
        bloque.title = `Agendar con ${profesional.nombre} a las ${formatoHora(hora)}`;
        bloque.append(el('span', null, 'Libre'));
        bloque.addEventListener('click', () => {
            emitir('reserva:prellenar', { fecha, hora, profesional: profesional.valor });
        });
        return bloque;
    }

    /** Lleva el scroll de la lista a la franja actual (solo si la lista tiene scroll propio). */
    function ubicarHoraActual(etiquetas, fecha) {
        if (lista.scrollHeight <= lista.clientHeight) return;
        const indice = ReservasAPI.HORAS.findIndex((hora) => !yaPaso(fecha, hora));
        if (indice < 0) { lista.scrollTop = lista.scrollHeight; return; } // el día ya terminó
        const etiqueta = indice > 0 ? etiquetas[indice - 1] : null; // una franja antes, como contexto
        lista.scrollTop = etiqueta ? etiqueta.offsetTop : 0;
    }

    /* ---------- Pintar ---------- */

    async function pintar() {
        const fecha = fechaActual;
        const reservas = await ReservasAPI.listarDelDia(fecha);
        if (fecha !== fechaActual) return; // cambiaron de día mientras cargaba

        const esHoy = fecha === fechaLocal();
        textoFecha.textContent = (esHoy ? 'Hoy · ' : '') + formatoFechaLarga(fecha);
        campoFecha.value = fecha;
        botonHoy.hidden = esHoy;

        const nodos = [];
        const etiquetas = [];

        // Columna de horas y separador del almuerzo.
        FILAS.forEach((fila, i) => {
            if (fila.pausa) {
                const pausa = el('div', 'schedule-break', 'Almuerzo');
                pausa.style.gridRow = String(i + 1);
                pausa.style.gridColumn = '1 / -1';
                nodos.push(pausa);
                return;
            }
            const pasada = yaPaso(fecha, fila.hora);
            const etiqueta = ubicar(el('div', 'time-label' + (pasada ? ' time-label--past' : ''), formatoHora(fila.hora)), i + 1, 1);
            etiquetas.push(etiqueta);
            nodos.push(etiqueta);
        });

        // Una columna por profesional: citas (ocupan varias filas), cupos libres y franjas pasadas.
        let cuposLibres = 0;
        profesionales.forEach((profesional, p) => {
            const columna = p + 2;
            const suyas = reservas.filter((r) => r.profesional === profesional.valor);
            let ocupadaHasta = '';

            for (const hora of ReservasAPI.HORAS) {
                if (hora < ocupadaHasta) continue; // la cuadrícula la cubre la cita anterior
                const fila = filaDeHora.get(hora);
                const reserva = suyas.find((r) => r.hora <= hora && r.horaFin > hora);

                if (reserva) {
                    const franjas = ReservasAPI.HORAS.filter((h) => h >= hora && h < reserva.horaFin).length;
                    nodos.push(ubicar(bloqueReservado(reserva, franjas), fila, columna, franjas));
                    ocupadaHasta = reserva.horaFin;
                } else if (yaPaso(fecha, hora)) {
                    nodos.push(ubicar(el('div', 'time-block-past', '—'), fila, columna));
                } else {
                    nodos.push(ubicar(bloqueLibre(fecha, hora, profesional), fila, columna));
                    cuposLibres++;
                }
            }
        });

        lista.replaceChildren(...nodos);
        contador.textContent = cuposLibres === 1 ? '1 cupo libre' : `${cuposLibres} cupos libres`;

        if (ubicarAlPintar) {
            ubicarAlPintar = false;
            if (esHoy) ubicarHoraActual(etiquetas, fecha);
            else lista.scrollTop = 0;
        }
    }

    function irA(fecha) {
        if (!fecha) return;
        fechaActual = fecha;
        ubicarAlPintar = true;
        pintar();
    }

    botonAnterior.addEventListener('click', () => irA(sumarDias(fechaActual, -1)));
    botonSiguiente.addEventListener('click', () => irA(sumarDias(fechaActual, 1)));
    botonHoy.addEventListener('click', () => irA(fechaLocal()));
    campoFecha.addEventListener('change', () => irA(campoFecha.value));

    escuchar('horario:ir-a', ({ fecha }) => irA(fecha));
    escuchar('reservas:cambiaron', pintar);

    pintar();
})();
