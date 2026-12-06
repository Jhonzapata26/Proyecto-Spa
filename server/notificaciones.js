/* =========================================================
   Avisos por Telegram para el equipo del centro (no para las clientas):
   - Agenda del día (a la hora HORA_AGENDA_DIARIA): todas las citas del día.
   - Cambios: cita nueva, reagendada o cancelada (no los que hace la misma persona que recibe).
   - Recordatorio MINUTOS_RECORDATORIO antes de cada cita de la profesional vinculada.
   Cada aviso entra primero a la tabla `notificaciones` (cifrado) y después se envía,
   con reintentos si no hay internet. Sin configurar (`npm run telegram`) no hace nada.
   El servidor solo envía: nunca lee los mensajes que le escriban al bot.
   ========================================================= */
const config = require('./config');
const { comando } = require('./comandos');
const { cifradorDe } = require('./db');
const { crearServicioReservas, fechaLocal, horaLocal } = require('./reservas');

const AJUSTE = 'telegram';
const DIAS_HISTORIAL = 30;

class ErrorTelegram extends Error {
    constructor(mensaje, { temporal = false } = {}) {
        super(mensaje);
        this.temporal = temporal; // sin internet o límite de envíos: conviene esperar antes de seguir
    }
}

/** Llama a un método de la API de bots de Telegram y devuelve su `result`. */
async function llamarTelegram(token, metodo, datos = {}, { timeoutMs = 15_000 } = {}) {
    let res;
    try {
        res = await fetch(`https://api.telegram.org/bot${token}/${metodo}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(datos),
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        // El mensaje no incluye la URL: lleva el token.
        throw new ErrorTelegram(`sin conexión con Telegram (${error.cause?.code || error.name})`, { temporal: true });
    }
    const cuerpo = await res.json().catch(() => ({}));
    if (!res.ok || !cuerpo.ok) {
        throw new ErrorTelegram(cuerpo.description || `Telegram respondió ${res.status}`, {
            temporal: res.status === 429 || res.status >= 500,
        });
    }
    return cuerpo.result;
}

const enviarMensaje = (token, chatId, texto) =>
    llamarTelegram(token, 'sendMessage', { chat_id: chatId, text: texto, disable_web_page_preview: true });

/* ---------- Formato de los mensajes ---------- */

const aMinutos = (hora) => { const [h, m] = hora.split(':').map(Number); return h * 60 + m; };
const aHora = (minutos) => `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;

function hora12(hora) {
    const [h, m] = hora.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const rango = (r) => `${hora12(r.hora)} – ${hora12(r.horaFin)}`;

function fechaLarga(fecha) {
    const [a, m, d] = fecha.split('-').map(Number);
    return new Date(a, m - 1, d).toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' });
}

const nombreDe = (lista, valor) => lista.find((x) => x.valor === valor)?.nombre ?? valor;
const servicio = (r) => nombreDe(config.SERVICIOS, r.servicio);
const profesional = (r) => nombreDe(config.PROFESIONALES, r.profesional);

/** Milisegundos de una fecha y hora locales ("2026-12-07", "09:30"). */
function aMs(fecha, hora = '00:00') {
    const [a, m, d] = fecha.split('-').map(Number);
    const [h, mi] = hora.split(':').map(Number);
    return new Date(a, m - 1, d, h, mi).getTime();
}

// Fin del horario de atención (final de la última franja).
const CIERRE = aHora(aMinutos(config.HORAS[config.HORAS.length - 1]) + config.MINUTOS_FRANJA);

const describir = (r) => `${r.cliente} · ${servicio(r)}\n${fechaLarga(r.fecha)}, ${rango(r)}\nCon ${profesional(r)}`;
const porQuien = (verbo, usuario) => (usuario ? `\n${verbo}: ${usuario.nombre}` : '');

function textoAgenda(fecha, citas) {
    const lineas = [`🌸 Agenda de hoy, ${fechaLarga(fecha)}`];
    if (citas.length === 0) {
        lineas.push('', 'No hay citas agendadas.');
        return lineas.join('\n');
    }
    lineas.push(citas.length === 1 ? '1 cita' : `${citas.length} citas`);
    for (const p of config.PROFESIONALES) {
        const suyas = citas.filter((r) => r.profesional === p.valor);
        lineas.push('', `${p.nombre}${suyas.length ? ` (${suyas.length})` : ''}`);
        if (suyas.length === 0) lineas.push('• Sin citas');
        for (const r of suyas) lineas.push(`• ${rango(r)}  ${r.cliente} · ${servicio(r)}`);
    }
    return lineas.join('\n');
}

/**
 * `enviar(token, chatId, texto)` y `ahora()` se pueden reemplazar en las pruebas.
 * La configuración es { token, bot, pausado, destinatarios: [{ chatId, nombre, usuarioId, profesional }] }.
 * En pausa no se encola ni se envía nada (la admin la activa desde la página).
 */
function crearNotificador(db, { enviar = enviarMensaje, ahora = () => new Date(), registrar = console } = {}) {
    const cifrador = cifradorDe(db);
    const reservas = crearServicioReservas(db);

    const consultas = {
        leerAjuste: db.prepare('SELECT valor FROM ajustes WHERE clave = ?'),
        guardarAjuste: db.prepare(`
            INSERT INTO ajustes (clave, valor) VALUES (?, ?)
            ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor`),
        borrarAjuste: db.prepare('DELETE FROM ajustes WHERE clave = ?'),
        descartarPendientes: db.prepare("DELETE FROM notificaciones WHERE estado = 'pendiente'"),
        encolar: db.prepare(`
            INSERT INTO notificaciones (clave, chat_id, texto, creada_en, vence_en, proximo_intento)
            VALUES (:clave, :chat, :texto, :ahora, :vence, :ahora)
            ON CONFLICT (clave) DO NOTHING`),
        existe: db.prepare('SELECT 1 FROM notificaciones WHERE clave = ?'),
        porEnviar: db.prepare(`
            SELECT * FROM notificaciones
            WHERE estado = 'pendiente' AND proximo_intento <= ? ORDER BY id LIMIT 20`),
        enviada: db.prepare(`
            UPDATE notificaciones SET estado = 'enviada', enviada_en = ?, intentos = intentos + 1, error = NULL
            WHERE id = ?`),
        fallo: db.prepare('UPDATE notificaciones SET intentos = intentos + 1, proximo_intento = ?, error = ? WHERE id = ?'),
        vencer: db.prepare("UPDATE notificaciones SET estado = 'vencida' WHERE estado = 'pendiente' AND vence_en <= ?"),
        limpiar: db.prepare("DELETE FROM notificaciones WHERE estado <> 'pendiente' AND creada_en < ?"),
        pendientes: db.prepare(`
            SELECT COUNT(*) AS cantidad,
                   SUM(intentos > 0) AS fallidos,
                   (SELECT error FROM notificaciones WHERE estado = 'pendiente' AND error IS NOT NULL
                    ORDER BY id DESC LIMIT 1) AS error
            FROM notificaciones WHERE estado = 'pendiente'`),
        ultimoEnvio: db.prepare("SELECT MAX(enviada_en) AS en FROM notificaciones WHERE estado = 'enviada'"),
    };

    let programado = false;
    let enviando = null;
    let fallando = false;

    /* ---------- Configuración (token y chat, cifrados en la tabla ajustes) ---------- */

    function configuracion() {
        const fila = consultas.leerAjuste.get(AJUSTE);
        if (!fila) return null;
        try {
            const cfg = JSON.parse(cifrador.leerCampo(fila.valor));
            return cfg && cfg.token && Array.isArray(cfg.destinatarios) && cfg.destinatarios.length ? cfg : null;
        } catch {
            return null;
        }
    }

    /** Guarda la configuración; los avisos pendientes para el chat anterior se descartan. */
    function guardarConfiguracion(cfg) {
        db.exec('BEGIN IMMEDIATE');
        try {
            consultas.descartarPendientes.run();
            consultas.guardarAjuste.run(AJUSTE, cifrador.campo(JSON.stringify(cfg)));
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    /** Configuración solo si los avisos están activos (configurados y sin pausa). */
    function activa() {
        const cfg = configuracion();
        return cfg && !cfg.pausado ? cfg : null;
    }

    /** Pausa o reanuda los avisos. Al pausar se descartan los pendientes (ya no servirían). */
    function pausar(pausado) {
        const cfg = configuracion();
        if (!cfg) return;
        guardarConfiguracion({ ...cfg, pausado: Boolean(pausado) });
    }

    /** Envía un mensaje de prueba a cada destinataria, sin pasar por la cola. Lanza si falla. */
    async function enviarPrueba() {
        const cfg = configuracion();
        if (!cfg) throw new Error('Los avisos por Telegram no están configurados.');
        for (const d of cfg.destinatarios) {
            await enviar(cfg.token, d.chatId, '👋 Mensaje de prueba de Serena: los avisos llegan bien.');
        }
    }

    function desactivar() {
        db.exec('BEGIN IMMEDIATE');
        try {
            consultas.descartarPendientes.run();
            consultas.borrarAjuste.run(AJUSTE);
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    /** Estado para la página de la admin y la consola (sin el token). */
    function estado() {
        const cfg = configuracion();
        const { cantidad, fallidos, error } = consultas.pendientes.get();
        return {
            configurado: Boolean(cfg),
            activo: Boolean(cfg && !cfg.pausado),
            pausado: Boolean(cfg?.pausado),
            bot: cfg?.bot ?? null,
            destinatarios: cfg
                ? cfg.destinatarios.map((d) => ({
                    nombre: d.nombre,
                    profesional: d.profesional ? nombreDe(config.PROFESIONALES, d.profesional) : null,
                }))
                : [],
            pendientes: cantidad,
            sinEnviar: fallidos || 0, // pendientes que ya fallaron al menos una vez
            ultimoError: fallidos ? error : null,
            ultimoEnvio: consultas.ultimoEnvio.get().en,
            horaAgenda: config.HORA_AGENDA_DIARIA,
            minutosRecordatorio: config.MINUTOS_RECORDATORIO,
            comandoConfigurar: comando('telegram'),
        };
    }

    /* ---------- Cola ---------- */

    /**
     * Encola un aviso para cada destinataria que cumpla `filtro`.
     * `texto` puede ser una función (destinataria) -> texto. `clave` evita repetirlo.
     */
    function encolar(texto, { clave = null, vence, filtro = () => true }) {
        const cfg = activa();
        if (!cfg) return 0;
        const t = ahora().getTime();
        let nuevos = 0;
        for (const d of cfg.destinatarios) {
            if (!filtro(d)) continue;
            const claveDe = clave ? `${clave}:${d.chatId}` : null;
            if (claveDe && consultas.existe.get(claveDe)) continue;
            const contenido = typeof texto === 'function' ? texto(d) : texto;
            nuevos += Number(consultas.encolar.run({
                clave: claveDe, chat: String(d.chatId), texto: cifrador.campo(contenido), ahora: t, vence,
            }).changes);
        }
        // Con el servidor en marcha, se envía de inmediato en vez de esperar la próxima revisión.
        if (nuevos && programado) setImmediate(() => enviarPendientes().catch(() => {}));
        return nuevos;
    }

    /** No avisarle a una persona lo que ella misma acaba de hacer. */
    const noEsQuien = (usuario) => (d) => !(usuario && d.usuarioId != null && d.usuarioId === usuario.id);

    /* ---------- Cambios en las citas (los llama app.js) ---------- */

    function citaCreada(r, usuario) {
        return encolar(`🆕 Nueva cita\n${describir(r)}${porQuien('Agendó', usuario)}`, {
            vence: aMs(r.fecha, r.hora), filtro: noEsQuien(usuario),
        });
    }

    function citaActualizada(antes, despues, usuario) {
        const mismoHorario = ['fecha', 'hora', 'horaFin', 'profesional'].every((k) => antes[k] === despues[k]);
        if (mismoHorario) return 0; // corregir nombre, teléfono o servicio no se avisa
        const cuando = (r) => `${fechaLarga(r.fecha)}, ${rango(r)} con ${profesional(r)}`;
        const texto = `🔁 Cita reagendada\n${despues.cliente} · ${servicio(despues)}\n` +
            `Antes: ${cuando(antes)}\nAhora: ${cuando(despues)}${porQuien('Cambió', usuario)}`;
        return encolar(texto, {
            vence: Math.max(aMs(antes.fecha, antes.hora), aMs(despues.fecha, despues.hora)),
            filtro: noEsQuien(usuario),
        });
    }

    function citaCancelada(r, usuario) {
        return encolar(`❌ Cita cancelada\n${describir(r)}\nLa hora quedó libre.${porQuien('Canceló', usuario)}`, {
            vence: aMs(r.fecha, r.hora), filtro: noEsQuien(usuario),
        });
    }

    /* ---------- Revisión periódica: agenda del día y recordatorios ---------- */

    function revisar() {
        if (!activa()) return;
        const t = ahora();
        const hoy = fechaLocal(t);
        const hora = horaLocal(t);
        const citas = reservas.delDia(hoy); // sin canceladas, ordenadas por hora

        if (hora >= config.HORA_AGENDA_DIARIA && hora < CIERRE) {
            encolar(() => textoAgenda(hoy, citas), { clave: `agenda:${hoy}`, vence: aMs(hoy, CIERRE) });
        }

        const limite = aHora(aMinutos(hora) + config.MINUTOS_RECORDATORIO);
        for (const r of citas) {
            if (r.estado !== 'agendada' || r.hora <= hora || r.hora > limite) continue;
            const faltan = aMinutos(r.hora) - aMinutos(hora);
            encolar(`⏰ Tu próxima cita es en ${faltan} min\n${r.cliente} · ${servicio(r)}\n${rango(r)}`, {
                // Si la cita se reagenda, la clave cambia y se recuerda la nueva hora.
                clave: `recordatorio:${r.id}:${r.fecha}T${r.hora}`,
                vence: aMs(r.fecha, r.hora),
                filtro: (d) => d.profesional === r.profesional,
            });
        }

        consultas.limpiar.run(t.getTime() - DIAS_HISTORIAL * 86_400_000);
    }

    /* ---------- Envío con reintentos ---------- */

    function enviarPendientes() {
        if (!enviando) enviando = enviarTodo().finally(() => { enviando = null; });
        return enviando;
    }

    async function enviarTodo() {
        const cfg = activa();
        if (!cfg) return;
        consultas.vencer.run(ahora().getTime()); // un recordatorio de una cita que ya empezó ya no sirve

        for (const fila of consultas.porEnviar.all(ahora().getTime())) {
            try {
                await enviar(cfg.token, fila.chat_id, cifrador.leerCampo(fila.texto));
                consultas.enviada.run(ahora().getTime(), fila.id);
                if (fallando) {
                    fallando = false;
                    registrar.log('📨 Avisos por Telegram: se reanudó el envío.');
                }
            } catch (error) {
                // Espera 1, 2, 4, 8... minutos (máximo 30) antes de reintentar.
                const espera = Math.min(2 ** fila.intentos, 30) * 60_000;
                consultas.fallo.run(ahora().getTime() + espera, String(error.message).slice(0, 300), fila.id);
                if (!fallando) {
                    fallando = true;
                    registrar.error(`⚠️  No se pudo enviar un aviso por Telegram (${error.message}). Se reintentará.`);
                }
                if (error.temporal) break; // sin internet: no insistir con los demás ahora
            }
        }
    }

    /** Arranca la revisión periódica (la usa index.js). Devuelve la función para detenerla. */
    function programar(cadaSegundos = config.REVISAR_AVISOS_SEGUNDOS) {
        programado = true;
        const paso = () => {
            try {
                revisar();
            } catch (error) {
                registrar.error(`⚠️  Avisos por Telegram: ${error.message}`);
            }
            enviarPendientes().catch((error) => registrar.error(`⚠️  Avisos por Telegram: ${error.message}`));
        };
        paso();
        const temporizador = setInterval(paso, cadaSegundos * 1000);
        temporizador.unref();
        return () => {
            programado = false;
            clearInterval(temporizador);
        };
    }

    return {
        configuracion, guardarConfiguracion, desactivar, pausar, enviarPrueba, estado,
        citaCreada, citaActualizada, citaCancelada,
        revisar, enviarPendientes, programar,
    };
}

module.exports = { crearNotificador, llamarTelegram, enviarMensaje, ErrorTelegram };
