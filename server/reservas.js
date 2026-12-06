/* =========================================================
   Reglas de negocio de las reservas (el servidor es la autoridad:
   el navegador valida para ayudar, pero aquí se decide).
   ========================================================= */
const crypto = require('node:crypto');
const { HORAS, MINUTOS_FRANJA, SERVICIOS, PROFESIONALES } = require('./config');
const { ErrorApp } = require('./errores');
const { transaccion, cifradorDe } = require('./db');

const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const RE_TELEFONO = /^\d{10}$/;

function fechaLocal(fecha = new Date()) {
    const a = fecha.getFullYear();
    const m = String(fecha.getMonth() + 1).padStart(2, '0');
    const d = String(fecha.getDate()).padStart(2, '0');
    return `${a}-${m}-${d}`;
}

function horaLocal(fecha = new Date()) {
    return `${String(fecha.getHours()).padStart(2, '0')}:${String(fecha.getMinutes()).padStart(2, '0')}`;
}

function esFechaValida(fecha) {
    if (typeof fecha !== 'string' || !RE_FECHA.test(fecha)) return false;
    const [a, m, d] = fecha.split('-').map(Number);
    const f = new Date(a, m - 1, d);
    return f.getFullYear() === a && f.getMonth() === m - 1 && f.getDate() === d;
}

function yaPaso(fecha, hora) {
    return fecha + hora <= fechaLocal() + horaLocal();
}

const aMinutos = (hora) => { const [h, m] = hora.split(':').map(Number); return h * 60 + m; };
const aHora = (minutos) => `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
const sumarMinutos = (hora, minutos) => aHora(aMinutos(hora) + minutos);

/**
 * Horas en que puede terminar una cita que empieza a `inicio`: el final de esa franja
 * y de las siguientes mientras sean seguidas (no cruza el almuerzo ni el cierre).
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

const invalido = (mensaje) => new ErrorApp(400, 'DATOS_INVALIDOS', mensaje);
const noExiste = () => new ErrorApp(404, 'NO_EXISTE', 'La cita ya no existe. Pudo haber sido borrada.');
const horaOcupada = () => new ErrorApp(409, 'HORA_OCUPADA', 'Ese horario se cruza con otra cita de esta profesional.');

/** Fila de la base de datos -> objeto que usa el navegador (descifra nombre y teléfono). */
function aReserva(fila, cifrador) {
    if (!fila) return null;
    return {
        id: fila.id,
        cliente: cifrador.leerCampo(fila.cliente),
        telefono: cifrador.leerCampo(fila.telefono),
        servicio: fila.servicio,
        profesional: fila.profesional,
        fecha: fila.fecha,
        hora: fila.hora,
        horaFin: fila.hora_fin,
        estado: fila.estado,
        creadaEn: fila.creada_en,
        modificadaEn: fila.modificada_en,
        atendidaEn: fila.atendida_en,
        canceladaEn: fila.cancelada_en,
    };
}

/** Limpia y valida los datos de una cita. */
function validar(datos) {
    const reserva = {
        cliente: String(datos.cliente ?? '').trim().replace(/\s+/g, ' '),
        telefono: String(datos.telefono ?? '').trim(),
        servicio: String(datos.servicio ?? ''),
        profesional: String(datos.profesional ?? ''),
        fecha: String(datos.fecha ?? ''),
        hora: String(datos.hora ?? ''),
        horaFin: String(datos.horaFin ?? ''),
    };

    if (reserva.cliente.length < 3 || reserva.cliente.length > 60) {
        throw invalido('El nombre de la clienta debe tener entre 3 y 60 letras.');
    }
    if (!RE_TELEFONO.test(reserva.telefono)) throw invalido('El teléfono debe tener 10 dígitos.');
    if (!SERVICIOS.some((s) => s.valor === reserva.servicio)) throw invalido('El servicio no existe.');
    if (!PROFESIONALES.some((p) => p.valor === reserva.profesional)) throw invalido('La profesional no existe.');
    if (!esFechaValida(reserva.fecha)) throw invalido('La fecha no es válida.');
    if (!HORAS.includes(reserva.hora)) throw invalido('La hora elegida no está dentro del horario de atención.');
    if (!finesPosibles(reserva.hora).includes(reserva.horaFin)) {
        throw invalido('La hora de finalización debe ser después del inicio, sin cruzar el almuerzo ni la hora de cierre.');
    }
    return reserva;
}

function esChoqueUnico(error) {
    return /UNIQUE constraint failed/i.test(error && error.message);
}

function crearServicioReservas(db) {
    const cifrador = cifradorDe(db);
    const aObjeto = (fila) => aReserva(fila, cifrador);
    // Nombre y teléfono se guardan cifrados (datos personales de la clienta).
    const cifrarPersonales = (reserva) => ({
        ...reserva, cliente: cifrador.campo(reserva.cliente), telefono: cifrador.campo(reserva.telefono),
    });

    const consultas = {
        porId: db.prepare('SELECT * FROM reservas WHERE id = ?'),
        delDia: db.prepare(`
            SELECT * FROM reservas WHERE fecha = ? AND estado <> 'cancelada' ORDER BY hora`),
        pendientes: db.prepare(`
            SELECT * FROM reservas WHERE estado = 'agendada' ORDER BY fecha, hora`),
        ocupadas: db.prepare(`
            SELECT hora, hora_fin FROM reservas
            WHERE fecha = ? AND profesional = ? AND estado <> 'cancelada' AND id <> ?
            ORDER BY hora`),
        // Dos citas se cruzan si una empieza antes de que la otra termine ("HH:MM" se compara como texto).
        choque: db.prepare(`
            SELECT 1 FROM reservas
            WHERE fecha = :fecha AND profesional = :profesional AND estado <> 'cancelada' AND id <> :excluir
              AND hora < :horaFin AND hora_fin > :hora`),
        insertar: db.prepare(`
            INSERT INTO reservas (id, cliente, telefono, servicio, profesional, fecha, hora, hora_fin, estado, creada_en, creada_por)
            VALUES (:id, :cliente, :telefono, :servicio, :profesional, :fecha, :hora, :horaFin, 'agendada', :creada_en, :creada_por)`),
        actualizar: db.prepare(`
            UPDATE reservas SET cliente = :cliente, telefono = :telefono, servicio = :servicio,
                profesional = :profesional, fecha = :fecha, hora = :hora, hora_fin = :horaFin, modificada_en = :ahora
            WHERE id = :id`),
        cancelar: db.prepare(`UPDATE reservas SET estado = 'cancelada', cancelada_en = ? WHERE id = ?`),
        atender: db.prepare(`UPDATE reservas SET estado = 'atendida', atendida_en = ? WHERE id = ?`),
        borrar: db.prepare('DELETE FROM reservas WHERE id = ?'),
    };

    const ahora = () => new Date().toISOString();

    function obtener(id) {
        const reserva = aObjeto(consultas.porId.get(String(id)));
        if (!reserva) throw noExiste();
        return reserva;
    }

    function obtenerPendiente(id) {
        const reserva = obtener(id);
        if (reserva.estado !== 'agendada') {
            throw new ErrorApp(409, 'NO_EDITABLE', `La cita ya está ${reserva.estado} y no se puede cambiar.`);
        }
        return reserva;
    }

    function verificarHoraLibre({ fecha, hora, horaFin, profesional }, excluirId = '') {
        if (consultas.choque.get({ fecha, profesional, hora, horaFin, excluir: excluirId })) throw horaOcupada();
    }

    return {
        delDia(fecha) {
            if (!esFechaValida(fecha)) throw invalido('La fecha no es válida.');
            return consultas.delDia.all(fecha).map(aObjeto);
        },

        pendientes() {
            return consultas.pendientes.all().map(aObjeto);
        },

        obtener,

        horasOcupadas(fecha, profesional, excluirId = '') {
            if (!esFechaValida(fecha)) throw invalido('La fecha no es válida.');
            return consultas.ocupadas.all(fecha, String(profesional), String(excluirId || ''))
                .map((f) => ({ hora: f.hora, horaFin: f.hora_fin }));
        },

        crear(datos, usuarioId = null) {
            const reserva = validar(datos);
            if (yaPaso(reserva.fecha, reserva.hora)) throw invalido('No se puede agendar en una hora que ya pasó.');

            try {
                return transaccion(db, () => {
                    verificarHoraLibre(reserva);
                    const id = crypto.randomUUID();
                    consultas.insertar.run({ id, ...cifrarPersonales(reserva), creada_en: ahora(), creada_por: usuarioId });
                    return obtener(id);
                });
            } catch (error) {
                if (esChoqueUnico(error)) throw horaOcupada();
                throw error;
            }
        },

        actualizar(id, datos) {
            try {
                return transaccion(db, () => {
                    const actual = obtenerPendiente(id);
                    const cambios = { ...datos };
                    // Si solo se mueve la hora de inicio, la cita conserva su duración.
                    if (cambios.hora !== undefined && cambios.horaFin === undefined) {
                        const duracion = aMinutos(actual.horaFin) - aMinutos(actual.hora);
                        cambios.horaFin = sumarMinutos(String(cambios.hora), duracion);
                    }
                    const reserva = validar({ ...actual, ...cambios });
                    const cambiaHorario = reserva.fecha !== actual.fecha || reserva.hora !== actual.hora;
                    if (cambiaHorario && yaPaso(reserva.fecha, reserva.hora)) {
                        throw invalido('No se puede reagendar a una hora que ya pasó.');
                    }
                    verificarHoraLibre(reserva, actual.id);
                    consultas.actualizar.run({ id: actual.id, ...cifrarPersonales(reserva), ahora: ahora() });
                    return obtener(actual.id);
                });
            } catch (error) {
                if (esChoqueUnico(error)) throw horaOcupada();
                throw error;
            }
        },

        cancelar(id) {
            return transaccion(db, () => {
                const reserva = obtenerPendiente(id);
                consultas.cancelar.run(ahora(), reserva.id);
                return obtener(reserva.id);
            });
        },

        marcarAtendida(id) {
            return transaccion(db, () => {
                const reserva = obtenerPendiente(id);
                if (reserva.fecha > fechaLocal()) {
                    throw new ErrorApp(409, 'NO_EDITABLE', 'La cita solo se puede marcar como atendida desde el día de la cita.');
                }
                consultas.atender.run(ahora(), reserva.id);
                return obtener(reserva.id);
            });
        },

        borrar(id) {
            const { changes } = consultas.borrar.run(String(id));
            if (changes === 0) throw noExiste();
        },
    };
}

module.exports = { crearServicioReservas, fechaLocal, horaLocal };
