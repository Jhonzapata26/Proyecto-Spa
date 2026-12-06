/* Pruebas de los avisos por Telegram:  npm test
   Telegram se simula (no sale nada a internet) y el reloj de los avisos se controla. */
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../db');
const { crearApp } = require('../app');
const { crearServicioAuth } = require('../auth');
const { crearNotificador, ErrorTelegram } = require('../notificaciones');

function fechaMas(dias) {
    const f = new Date();
    f.setDate(f.getDate() + dias);
    return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}
const DIA = fechaMas(3); // el "hoy" del reloj simulado: en el futuro para poder agendar
const relojEn = (hora, fecha = DIA) => new Date(`${fecha}T${hora}:00`);

const cita = (extra = {}) => ({
    cliente: 'Ana Gómez', telefono: '3001234567', servicio: 'masaje',
    profesional: 'ximena', fecha: DIA, hora: '10:00', horaFin: '11:30', ...extra,
});

let db; let servidor; let base; let notificador; let enviados; let reloj; let fallar; let ximena;

function cliente() {
    let cookie = '';
    return async function pedir(metodo, ruta, cuerpo) {
        const headers = { 'Content-Type': 'application/json', 'X-Serena': '1' };
        if (cookie) headers.Cookie = cookie;
        const res = await fetch(base + ruta, { method: metodo, headers, body: cuerpo && JSON.stringify(cuerpo) });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const texto = await res.text();
        return { status: res.status, body: texto ? JSON.parse(texto) : null };
    };
}

async function ingresar(usuario, clave) {
    const pedir = cliente();
    assert.equal((await pedir('POST', '/api/sesion', { usuario, clave })).status, 200);
    return pedir;
}

const filas = () => db.prepare('SELECT * FROM notificaciones ORDER BY id').all();

beforeEach(async () => {
    db = abrir(':memory:');
    const auth = crearServicioAuth(db);
    ximena = auth.crearUsuario({ usuario: 'ximena', nombre: 'Ximena', rol: 'admin', clave: 'clave-admin-123' });
    auth.crearUsuario({ usuario: 'recepcion', nombre: 'Laura', rol: 'recepcionista', clave: 'clave-recep-123' });
    enviados = [];
    fallar = null;
    reloj = relojEn('07:00');
    notificador = crearNotificador(db, {
        ahora: () => reloj,
        registrar: { log() {}, error() {} },
        enviar: async (token, chatId, texto) => {
            if (fallar) throw fallar;
            enviados.push({ token, chatId, texto });
        },
    });
    servidor = crearApp(db, { notificador }).listen(0);
    await new Promise((r) => servidor.once('listening', r));
    base = `http://127.0.0.1:${servidor.address().port}`;
});

afterEach(() => {
    servidor.close();
    db.close();
});

function configurar() {
    notificador.guardarConfiguracion({
        token: '123456:token-de-prueba', bot: 'serena_prueba_bot',
        destinatarios: [{ chatId: 555, nombre: 'Ximena', usuarioId: ximena.id, profesional: 'ximena' }],
    });
}

test('sin configurar no se encola ni se envía nada', async () => {
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    assert.equal((await recepcion('POST', '/api/reservas', cita())).status, 201);
    reloj = relojEn('08:00');
    notificador.revisar();
    await notificador.enviarPendientes();
    assert.equal(filas().length, 0);
    assert.equal(enviados.length, 0);
    assert.equal(notificador.estado().activo, false);
});

test('la configuración y los avisos quedan cifrados en la base', async () => {
    configurar();
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    await recepcion('POST', '/api/reservas', cita());

    const ajuste = db.prepare("SELECT valor FROM ajustes WHERE clave = 'telegram'").get().valor;
    assert.match(ajuste, /^c1:/);
    assert.doesNotMatch(ajuste, /token-de-prueba/);
    const [fila] = filas();
    assert.match(fila.texto, /^c1:/);
    assert.doesNotMatch(fila.texto, /Ana/);
});

test('cita nueva, reagendada y cancelada avisan con el nombre de la clienta', async () => {
    configurar();
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    const { body: nueva } = await recepcion('POST', '/api/reservas', cita());
    // Corregir el teléfono no es reagendar: no avisa.
    await recepcion('PATCH', `/api/reservas/${nueva.id}`, { telefono: '3009999999' });
    await recepcion('PATCH', `/api/reservas/${nueva.id}`, { hora: '14:00' });
    await recepcion('POST', `/api/reservas/${nueva.id}/cancelar`);
    await notificador.enviarPendientes();

    assert.equal(enviados.length, 3);
    assert.ok(enviados.every((m) => m.chatId === '555' && m.token === '123456:token-de-prueba'));
    const [creada, reagendada, cancelada] = enviados.map((m) => m.texto);
    assert.match(creada, /Nueva cita\nAna Gómez · Masaje/);
    assert.match(creada, /10:00 AM – 11:30 AM/);
    assert.match(creada, /Agendó: Laura/);
    assert.match(reagendada, /Antes: .*10:00 AM – 11:30 AM con Ximena\nAhora: .*2:00 PM – 3:30 PM con Ximena/);
    assert.match(cancelada, /Cita cancelada/);
    assert.doesNotMatch(enviados.map((m) => m.texto).join(), /3001234567|3009999999/); // nunca el teléfono
});

test('no le avisa a Ximena lo que ella misma hace', async () => {
    configurar();
    const admin = await ingresar('ximena', 'clave-admin-123');
    assert.equal((await admin('POST', '/api/reservas', cita())).status, 201);
    assert.equal(filas().length, 0);
});

test('agenda del día: desde las 8:00, una sola vez, con las citas de las dos profesionales', async () => {
    configurar();
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    await recepcion('POST', '/api/reservas', cita({ hora: '09:00', horaFin: '10:30' }));
    await recepcion('POST', '/api/reservas', cita({ cliente: 'Sofía Ruiz', profesional: 'maria', servicio: 'facial' }));
    await notificador.enviarPendientes();
    enviados = [];

    reloj = relojEn('07:59');
    notificador.revisar();
    await notificador.enviarPendientes();
    assert.equal(enviados.length, 0);

    reloj = relojEn('08:00');
    notificador.revisar();
    reloj = relojEn('08:01');
    notificador.revisar();
    await notificador.enviarPendientes();
    assert.equal(enviados.length, 1);
    const agenda = enviados[0].texto;
    assert.match(agenda, /Agenda de hoy/);
    assert.match(agenda, /2 citas/);
    assert.match(agenda, /Ximena \(1\)\n• 9:00 AM – 10:30 AM  Ana Gómez · Masaje/);
    assert.match(agenda, /María \(1\)\n• 10:00 AM – 11:30 AM  Sofía Ruiz · Limpieza facial/);
});

test('recordatorio 15 minutos antes, solo de las citas de Ximena y una vez', async () => {
    configurar();
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    await recepcion('POST', '/api/reservas', cita({ hora: '11:00', horaFin: '12:00' }));
    await recepcion('POST', '/api/reservas', cita({ profesional: 'maria', hora: '11:00', horaFin: '12:00' }));
    db.exec('DELETE FROM notificaciones'); // fuera los avisos de "nueva cita"
    reloj = relojEn('10:44');
    notificador.revisar();
    assert.equal(filas().filter((f) => f.clave?.startsWith('recordatorio')).length, 0);

    reloj = relojEn('10:45');
    notificador.revisar();
    reloj = relojEn('10:50');
    notificador.revisar();
    await notificador.enviarPendientes();
    const recordatorios = enviados.filter((m) => m.texto.startsWith('⏰'));
    assert.equal(recordatorios.length, 1);
    assert.match(recordatorios[0].texto, /en 15 min\nAna Gómez · Masaje\n11:00 AM – 12:00 PM/);
});

test('sin internet se reintenta más tarde y luego se envía; lo vencido se descarta', async () => {
    configurar();
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    reloj = relojEn('09:00');
    await recepcion('POST', '/api/reservas', cita({ hora: '09:30', horaFin: '10:00' }));
    await recepcion('POST', '/api/reservas', cita({ hora: '15:00', horaFin: '16:00' }));

    fallar = new ErrorTelegram('sin conexión con Telegram (ENOTFOUND)', { temporal: true });
    await notificador.enviarPendientes();
    assert.equal(enviados.length, 0);
    assert.equal(notificador.estado().pendientes, 2);
    assert.match(notificador.estado().ultimoError, /sin conexión/);

    // Vuelve internet, pero la primera cita ya empezó: su aviso ya no sirve.
    fallar = null;
    reloj = relojEn('09:30');
    await notificador.enviarPendientes();
    assert.equal(enviados.length, 1);
    assert.match(enviados[0].texto, /3:00 PM – 4:00 PM/);
    assert.deepEqual(filas().map((f) => f.estado), ['vencida', 'enviada']);
});

test('desactivar descarta lo pendiente y deja de avisar', async () => {
    configurar();
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    await recepcion('POST', '/api/reservas', cita());
    notificador.desactivar();
    await notificador.enviarPendientes();
    await recepcion('POST', '/api/reservas', cita({ hora: '15:00', horaFin: '16:00' }));
    assert.equal(enviados.length, 0);
    assert.equal(filas().length, 0);
});

/* ---------- Panel de la administradora: /api/avisos ---------- */

test('solo la administradora ve el estado, y nunca el token', async () => {
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    assert.equal((await recepcion('GET', '/api/avisos')).status, 403);
    assert.equal((await recepcion('POST', '/api/avisos/prueba')).status, 403);
    assert.equal((await recepcion('PATCH', '/api/avisos', { pausado: true })).status, 403);

    const admin = await ingresar('ximena', 'clave-admin-123');
    let r = await admin('GET', '/api/avisos');
    assert.equal(r.status, 200);
    assert.equal(r.body.configurado, false);
    assert.match(r.body.comandoConfigurar, /telegram/i);
    assert.equal((await admin('POST', '/api/avisos/prueba')).status, 409);
    assert.equal((await admin('PATCH', '/api/avisos', { pausado: true })).body.codigo, 'AVISOS_SIN_CONFIGURAR');

    configurar();
    r = await admin('GET', '/api/avisos');
    assert.equal(r.body.activo, true);
    assert.deepEqual(r.body.destinatarios, [{ nombre: 'Ximena', profesional: 'Ximena' }]);
    assert.doesNotMatch(JSON.stringify(r.body), /token-de-prueba/);
});

test('enviar prueba: llega directo, o devuelve el error de Telegram', async () => {
    configurar();
    const admin = await ingresar('ximena', 'clave-admin-123');
    assert.equal((await admin('POST', '/api/avisos/prueba')).status, 204);
    assert.match(enviados[0].texto, /prueba/);

    fallar = new ErrorTelegram('Forbidden: bot was blocked by the user');
    const r = await admin('POST', '/api/avisos/prueba');
    assert.equal(r.status, 502);
    assert.equal(r.body.codigo, 'TELEGRAM');
    assert.match(r.body.mensaje, /blocked/);
});

test('en pausa no se encola ni se envía; al reanudar vuelve a avisar', async () => {
    configurar();
    const admin = await ingresar('ximena', 'clave-admin-123');
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    await recepcion('POST', '/api/reservas', cita());

    assert.equal((await admin('PATCH', '/api/avisos', { pausado: 'si' })).status, 400);
    const r = await admin('PATCH', '/api/avisos', { pausado: true });
    assert.equal(r.body.pausado, true);
    assert.equal(r.body.activo, false);
    assert.equal(filas().length, 0); // lo pendiente se descarta

    await recepcion('POST', '/api/reservas', cita({ hora: '15:00', horaFin: '16:00' }));
    reloj = relojEn('08:00');
    notificador.revisar();
    await notificador.enviarPendientes();
    assert.equal(enviados.length, 0);

    await admin('PATCH', '/api/avisos', { pausado: false });
    notificador.revisar();
    await notificador.enviarPendientes();
    assert.equal(enviados.length, 1);
    assert.match(enviados[0].texto, /Agenda de hoy/);
});

test('el estado cuenta los avisos que fallaron y el último envío', async () => {
    configurar();
    const recepcion = await ingresar('recepcion', 'clave-recep-123');
    await recepcion('POST', '/api/reservas', cita());
    assert.equal(notificador.estado().sinEnviar, 0); // en cola, todavía sin intentar: no es problema

    fallar = new ErrorTelegram('sin conexión con Telegram (ENOTFOUND)', { temporal: true });
    await notificador.enviarPendientes();
    let estado = notificador.estado();
    assert.equal(estado.sinEnviar, 1);
    assert.match(estado.ultimoError, /ENOTFOUND/);
    assert.equal(estado.ultimoEnvio, null);

    fallar = null;
    reloj = new Date(reloj.getTime() + 5 * 60_000);
    await notificador.enviarPendientes();
    estado = notificador.estado();
    assert.equal(estado.sinEnviar, 0);
    assert.equal(estado.ultimoError, null);
    assert.equal(estado.ultimoEnvio, reloj.getTime());
});
