/* Pruebas de gestión de usuarios y cambio de contraseña:  npm test
   Usan una base de datos en memoria: no tocan data/serena.db. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../db');
const { crearApp } = require('../app');
const { crearServicioAuth } = require('../auth');

let servidor;
let base;

/** Cliente HTTP con su propia cookie de sesión. */
function cliente() {
    let cookie = '';
    return async function pedir(metodo, ruta, cuerpo) {
        const headers = { 'Content-Type': 'application/json', 'X-Serena': '1' };
        if (cookie) headers.Cookie = cookie;
        const res = await fetch(base + ruta, {
            method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const texto = await res.text();
        return { status: res.status, body: texto ? JSON.parse(texto) : null };
    };
}

async function ingresar(usuario, clave) {
    const c = cliente();
    const r = await c('POST', '/api/sesion', { usuario, clave });
    return { c, status: r.status };
}

let admin;
let recepcion;
let idAdmin;

before(async () => {
    const db = abrir(':memory:');
    const auth = crearServicioAuth(db);
    idAdmin = auth.crearUsuario({ usuario: 'admin', nombre: 'Admin', rol: 'admin', clave: 'clave-admin-123' }).id;
    auth.crearUsuario({ usuario: 'recepcion', nombre: 'Recepción', rol: 'recepcionista', clave: 'clave-recep-123' });
    servidor = crearApp(db).listen(0);
    await new Promise((r) => servidor.once('listening', r));
    base = `http://127.0.0.1:${servidor.address().port}`;
    admin = (await ingresar('admin', 'clave-admin-123')).c;
    recepcion = (await ingresar('recepcion', 'clave-recep-123')).c;
});

after(() => servidor.close());

test('solo la administradora ve y gestiona usuarios', async () => {
    assert.equal((await recepcion('GET', '/api/usuarios')).status, 403);
    assert.equal((await recepcion('POST', '/api/usuarios', {
        usuario: 'otra', nombre: 'Otra', rol: 'admin', clave: 'clave-otra-123',
    })).status, 403);

    const lista = await admin('GET', '/api/usuarios');
    assert.equal(lista.status, 200);
    assert.deepEqual(lista.body.map((u) => u.usuario).sort(), ['admin', 'recepcion']);
    assert.ok(lista.body.every((u) => !('clave_hash' in u) && !('claveHash' in u)), 'nunca se envía el hash');
});

test('crear usuario: valida datos y no repite nombres', async () => {
    const creado = await admin('POST', '/api/usuarios', {
        usuario: 'laura', nombre: 'Laura', rol: 'recepcionista', clave: 'clave-laura-1',
    });
    assert.equal(creado.status, 201);
    assert.equal(creado.body.activo, true);
    assert.equal((await ingresar('laura', 'clave-laura-1')).status, 200);

    const repetido = await admin('POST', '/api/usuarios', {
        usuario: 'LAURA', nombre: 'Otra Laura', rol: 'recepcionista', clave: 'clave-laura-2',
    });
    assert.equal(repetido.status, 409);
    assert.equal(repetido.body.codigo, 'USUARIO_EXISTE');

    const casos = [
        { usuario: 'con espacio', nombre: 'X Y', rol: 'recepcionista', clave: 'clave-12345' },
        { usuario: 'corta', nombre: 'Corta', rol: 'recepcionista', clave: '1234567' },
        { usuario: 'sinrol', nombre: 'Sin Rol', rol: 'jefa', clave: 'clave-12345' },
        { usuario: 'sinnombre', nombre: ' ', rol: 'recepcionista', clave: 'clave-12345' },
    ];
    for (const datos of casos) assert.equal((await admin('POST', '/api/usuarios', datos)).status, 400, JSON.stringify(datos));
});

test('desactivar cierra la sesión y bloquea el ingreso; reactivar lo devuelve', async () => {
    const { body: nuevo } = await admin('POST', '/api/usuarios', {
        usuario: 'temporal', nombre: 'Temporal', rol: 'recepcionista', clave: 'clave-temp-123',
    });
    const { c: sesion } = await ingresar('temporal', 'clave-temp-123');
    assert.equal((await sesion('GET', '/api/sesion')).status, 200);

    const desactivado = await admin('PATCH', `/api/usuarios/${nuevo.id}`, { activo: false });
    assert.equal(desactivado.status, 200);
    assert.equal(desactivado.body.activo, false);
    assert.equal((await sesion('GET', '/api/sesion')).status, 401);
    assert.equal((await ingresar('temporal', 'clave-temp-123')).status, 401);

    await admin('PATCH', `/api/usuarios/${nuevo.id}`, { activo: true, nombre: 'Temporal Dos', rol: 'admin' });
    const { c: otraVez, status } = await ingresar('temporal', 'clave-temp-123');
    assert.equal(status, 200);
    assert.equal((await otraVez('GET', '/api/sesion')).body.usuario.rol, 'admin');
    assert.equal((await otraVez('GET', '/api/sesion')).body.usuario.nombre, 'Temporal Dos');

    // Vuelve a recepcionista para no afectar la prueba de "última administradora".
    await admin('PATCH', `/api/usuarios/${nuevo.id}`, { rol: 'recepcionista' });
});

test('nadie se quita su propio acceso y siempre queda una administradora', async () => {
    const propio = await admin('PATCH', `/api/usuarios/${idAdmin}`, { activo: false });
    assert.equal(propio.status, 409);
    assert.equal((await admin('PATCH', `/api/usuarios/${idAdmin}`, { rol: 'recepcionista' })).status, 409);
    // El nombre propio sí se puede cambiar.
    assert.equal((await admin('PATCH', `/api/usuarios/${idAdmin}`, { nombre: 'Administradora' })).status, 200);

    // Una segunda admin no puede dejar sin administradoras al sistema... salvo que quede otra activa.
    const { body: segunda } = await admin('POST', '/api/usuarios', {
        usuario: 'admin2', nombre: 'Admin Dos', rol: 'admin', clave: 'clave-admin2-1',
    });
    const { c: admin2 } = await ingresar('admin2', 'clave-admin2-1');
    assert.equal((await admin2('PATCH', `/api/usuarios/${idAdmin}`, { rol: 'recepcionista' })).status, 200);
    // Ahora admin2 es la única administradora activa.
    assert.equal((await admin2('PATCH', `/api/usuarios/${segunda.id}`, { activo: false })).status, 409);
    // Se deja como estaba.
    assert.equal((await admin2('PATCH', `/api/usuarios/${idAdmin}`, { rol: 'admin' })).status, 200);

    assert.equal((await admin('PATCH', '/api/usuarios/9999', { nombre: 'Nadie' })).status, 404);
    assert.equal((await admin('PATCH', `/api/usuarios/${segunda.id}`, { activo: 'no' })).status, 400);
});

test('restablecer la contraseña de otra persona cierra sus sesiones', async () => {
    const { body: lista } = await admin('GET', '/api/usuarios');
    const idRecep = lista.find((u) => u.usuario === 'recepcion').id;
    const { c: sesionRecep } = await ingresar('recepcion', 'clave-recep-123');

    assert.equal((await admin('POST', `/api/usuarios/${idRecep}/clave`, { clave: 'corta' })).status, 400);
    assert.equal((await admin('POST', `/api/usuarios/${idRecep}/clave`, { clave: 'nueva-recep-123' })).status, 204);
    assert.equal((await sesionRecep('GET', '/api/sesion')).status, 401);
    assert.equal((await ingresar('recepcion', 'clave-recep-123')).status, 401);
    assert.equal((await ingresar('recepcion', 'nueva-recep-123')).status, 200);

    // La propia se cambia desde "Cambiar mi contraseña".
    assert.equal((await admin('POST', `/api/usuarios/${idAdmin}/clave`, { clave: 'otra-clave-123' })).status, 409);
});

test('cambiar mi contraseña pide la actual y cierra mis otras sesiones', async () => {
    await admin('POST', '/api/usuarios', { usuario: 'sofia', nombre: 'Sofía', rol: 'recepcionista', clave: 'clave-sofia-1' });
    const { c: aqui } = await ingresar('sofia', 'clave-sofia-1');
    const { c: enOtroEquipo } = await ingresar('sofia', 'clave-sofia-1');

    const mala = await aqui('POST', '/api/sesion/clave', { claveActual: 'equivocada', claveNueva: 'clave-sofia-2' });
    assert.equal(mala.status, 400);
    assert.equal((await aqui('POST', '/api/sesion/clave', { claveActual: 'clave-sofia-1', claveNueva: 'corta' })).status, 400);
    assert.equal((await aqui('POST', '/api/sesion/clave', { claveActual: 'clave-sofia-1', claveNueva: 'clave-sofia-1' })).status, 400);

    assert.equal((await aqui('POST', '/api/sesion/clave', { claveActual: 'clave-sofia-1', claveNueva: 'clave-sofia-2' })).status, 204);
    assert.equal((await aqui('GET', '/api/sesion')).status, 200, 'la sesión actual sigue abierta');
    assert.equal((await enOtroEquipo('GET', '/api/sesion')).status, 401, 'las otras sesiones se cierran');
    assert.equal((await ingresar('sofia', 'clave-sofia-2')).status, 200);

    // Sin sesión no se puede.
    assert.equal((await cliente()('POST', '/api/sesion/clave', { claveActual: 'x', claveNueva: 'clave-nueva-1' })).status, 401);
});
