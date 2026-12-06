/* =========================================================
   Configura los avisos por Telegram:  npm run telegram
   Vincula el bot del centro con el Telegram de una persona del equipo,
   envía un mensaje de prueba o desactiva los avisos.
   Puede usarse con el servidor encendido: toma los cambios en un minuto.
   ========================================================= */
const crypto = require('node:crypto');
const { PROFESIONALES } = require('../config');
const { abrir, avisarClaveNueva } = require('../db');
const { crearServicioAuth } = require('../auth');
const { crearNotificador, llamarTelegram, enviarMensaje } = require('../notificaciones');
const { crearConsola } = require('./consola');

const RE_TOKEN = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const ESPERA_CODIGO_MINUTOS = 5;

/** Elige una opción de una lista numerada (0 = la opción `cero`, si se da). */
async function elegir(consola, titulo, opciones, cero = null) {
    console.log(`\n${titulo}`);
    opciones.forEach((o, i) => console.log(`   ${i + 1}) ${o.texto}`));
    if (cero) console.log(`   0) ${cero}`);
    for (;;) {
        const n = Number(await consola.preguntar('Número: '));
        if (cero && n === 0) return null;
        if (Number.isInteger(n) && n >= 1 && n <= opciones.length) return opciones[n - 1].valor;
        console.log('   Escribe uno de los números de la lista.');
    }
}

/** Espera a que alguien le envíe `codigo` al bot por chat privado. Devuelve ese chat. */
async function esperarCodigo(token, codigo) {
    await llamarTelegram(token, 'deleteWebhook'); // getUpdates no funciona si el bot tiene webhook
    const hasta = Date.now() + ESPERA_CODIGO_MINUTOS * 60_000;
    let offset;
    while (Date.now() < hasta) {
        const novedades = await llamarTelegram(token, 'getUpdates',
            { offset, timeout: 25, allowed_updates: ['message'] }, { timeoutMs: 40_000 });
        for (const n of novedades) {
            offset = n.update_id + 1;
            const m = n.message;
            if (m && m.chat?.type === 'private' && String(m.text || '').includes(codigo)) {
                await llamarTelegram(token, 'getUpdates', { offset, timeout: 0 }); // marcar como leídas
                return m.chat;
            }
        }
    }
    throw new Error(`No llegó el código en ${ESPERA_CODIGO_MINUTOS} minutos. Vuelve a intentarlo.`);
}

async function vincular(consola, notificador, auth) {
    console.log(`
Paso 1. Crea el bot del centro (una sola vez):
   - En Telegram busca  @BotFather  (con la insignia azul de verificado) y envíale  /newbot
   - Ponle un nombre (por ejemplo "Serena Agenda") y un usuario terminado en "bot".
   - BotFather te da un token parecido a  123456789:AAH...  Cópialo.
   No compartas el token: con él cualquiera podría escribir como el bot.`);

    const token = await consola.preguntar('\nPega el token del bot (no se ve al escribir): ', { oculto: true });
    if (!RE_TOKEN.test(token)) throw new Error('Eso no parece un token de bot. Cópialo completo desde BotFather.');
    const bot = await llamarTelegram(token, 'getMe').catch((error) => {
        throw new Error(`Telegram no aceptó el token (${error.message}).`);
    });
    console.log(`✅ Bot encontrado: @${bot.username}`);

    const codigo = String(crypto.randomInt(100000, 1000000));
    console.log(`
Paso 2. Desde el Telegram de quien va a recibir los avisos:
   - Abre  https://t.me/${bot.username}  y toca "Iniciar".
   - Envíale este código:  ${codigo}
Esperando el código (hasta ${ESPERA_CODIGO_MINUTOS} minutos)...`);
    const chat = await esperarCodigo(token, codigo);
    const nombreChat = [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || 'sin nombre';
    console.log(`✅ Código recibido de: ${nombreChat}${chat.username ? ` (@${chat.username})` : ''}`);

    const usuarios = auth.listarTodos().filter((u) => u.activo);
    const usuario = await elegir(consola,
        '¿Qué usuario de Serena es? (no le llegan avisos de los cambios que haga ella misma)',
        usuarios.map((u) => ({ texto: `${u.nombre} (${u.usuario}, ${u.rol})`, valor: u })),
        'Ninguno');
    const profesional = await elegir(consola,
        '¿Atiende clientas? Recibe un recordatorio antes de cada una de sus citas:',
        PROFESIONALES.map((p) => ({ texto: p.nombre, valor: p.valor })),
        'No atiende (sin recordatorios)');

    const nombre = usuario?.nombre || nombreChat;
    notificador.guardarConfiguracion({
        token,
        bot: bot.username,
        destinatarios: [{ chatId: chat.id, nombre, usuarioId: usuario?.id ?? null, profesional }],
    });
    await enviarMensaje(token, chat.id,
        '✅ Serena quedó conectada.\nAquí llegarán la agenda del día, las citas nuevas, reagendadas o canceladas' +
        (profesional ? ' y un recordatorio antes de cada una de tus citas.' : '.'));
    console.log(`\n✅ Listo: los avisos le llegarán a ${nombre}. Si Serena está encendida, empiezan en un minuto.\n`);
}

(async () => {
    let db;
    try {
        db = abrir();
    } catch (error) {
        console.error(`\n❌ ${error.message}\n`);
        process.exitCode = 1;
        return;
    }
    avisarClaveNueva(db);
    const notificador = crearNotificador(db);
    const auth = crearServicioAuth(db);
    const consola = crearConsola();

    console.log('\n🌸 Avisos de Serena por Telegram');
    console.log('   Necesitan internet en este equipo. Sin internet la agenda sigue funcionando');
    console.log('   y los avisos se envían cuando vuelva la conexión.');

    try {
        const estado = notificador.estado();
        if (!estado.configurado) {
            console.log('\nEstado: desactivados.');
            await vincular(consola, notificador, auth);
        } else {
            const quien = estado.destinatarios.map((d) => d.nombre).join(', ');
            console.log(`\nEstado: ${estado.pausado ? 'en pausa' : 'activos'}. Bot @${estado.bot}, le llegan a ${quien}.`);
            if (estado.sinEnviar) {
                console.log(`   Avisos sin enviar: ${estado.sinEnviar}` +
                    (estado.ultimoError ? ` (último error: ${estado.ultimoError})` : ''));
            }
            const accion = await elegir(consola, '¿Qué quieres hacer?', [
                { texto: 'Enviar un mensaje de prueba', valor: 'prueba' },
                { texto: 'Vincular otra vez (otro bot u otra persona)', valor: 'vincular' },
                { texto: 'Desactivar los avisos', valor: 'desactivar' },
            ], 'Salir');

            if (accion === 'prueba') {
                await notificador.enviarPrueba();
                console.log('\n✅ Mensaje de prueba enviado. Revisa Telegram.\n');
            } else if (accion === 'vincular') {
                await vincular(consola, notificador, auth);
            } else if (accion === 'desactivar') {
                const ok = await consola.preguntar('Escribe DESACTIVAR para confirmar: ');
                if (ok === 'DESACTIVAR') {
                    notificador.desactivar();
                    console.log('\n✅ Avisos desactivados. Puedes borrar el bot en @BotFather si ya no lo usarás.\n');
                } else {
                    console.log('\nNo se cambió nada.\n');
                }
            }
        }
        process.exitCode = 0;
    } catch (error) {
        console.error(`\n❌ ${error.message}\n`);
        process.exitCode = 1;
    } finally {
        consola.cerrar();
        db.close();
    }
})();
