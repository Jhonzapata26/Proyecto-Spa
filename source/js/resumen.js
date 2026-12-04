/* =========================================================
   Resumen del día (fila de tarjetas arriba):
   citas de hoy, atendidas, por cerrar y cupos libres que quedan.
   ========================================================= */
(() => {
    const { fechaLocal, yaPaso, sumarMinutos, profesionales, escuchar } = Utils;
    const { MINUTOS_FRANJA } = window.SERENA_CONFIG;

    const total = document.getElementById('summary-total');
    const atendidas = document.getElementById('summary-done');
    const porCerrar = document.getElementById('summary-overdue');
    const tarjetaPorCerrar = document.getElementById('summary-overdue-card');
    const libres = document.getElementById('summary-free');

    async function pintar() {
        const hoy = fechaLocal();
        const [delDia, pendientes] = await Promise.all([
            ReservasAPI.listarDelDia(hoy), // sin las canceladas
            ReservasAPI.listarPendientes(),
        ]);

        const vencidas = pendientes.filter((r) => yaPaso(r.fecha, r.horaFin)).length;

        // Cupos que aún se pueden agendar hoy: franjas por venir × profesionales sin cita.
        let cupos = 0;
        for (const hora of ReservasAPI.HORAS) {
            if (yaPaso(hoy, hora)) continue;
            const fin = sumarMinutos(hora, MINUTOS_FRANJA);
            cupos += profesionales.filter(
                (p) => !delDia.some((r) => r.profesional === p.valor && r.hora < fin && r.horaFin > hora),
            ).length;
        }

        total.textContent = delDia.length;
        atendidas.textContent = delDia.filter((r) => r.estado === 'atendida').length;
        porCerrar.textContent = vencidas;
        tarjetaPorCerrar.classList.toggle('summary-card--warning', vencidas > 0);
        libres.textContent = cupos;
    }

    escuchar('reservas:cambiaron', pintar);
    pintar();
})();
