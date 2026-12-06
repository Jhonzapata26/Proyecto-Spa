/* =========================================================
   Resumen del día (fila de tarjetas arriba):
   citas de hoy, atendidas, por cerrar y cupos libres que quedan.
   ========================================================= */
(() => {
    const { fechaLocal, yaPaso, cuposLibres, escuchar } = Utils;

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

        total.textContent = delDia.length;
        atendidas.textContent = delDia.filter((r) => r.estado === 'atendida').length;
        porCerrar.textContent = vencidas;
        tarjetaPorCerrar.classList.toggle('summary-card--warning', vencidas > 0);
        libres.textContent = cuposLibres(hoy, delDia); // cupos de 1 h 30 que aún se pueden agendar
    }

    escuchar('reservas:cambiaron', pintar);
    pintar();
})();
