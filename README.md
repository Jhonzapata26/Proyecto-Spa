# Serena – Sistema de agendamiento

Sistema web para agendar citas en **Serena Centro Estético**. Corre en el equipo de recepción
y guarda la información en una base de datos local (SQLite), sin servicios externos.

## Requisitos

- [Node.js](https://nodejs.org/) **22.13 o superior** (trae SQLite incluido).

## Instalación

```bash
npm install
npm run crear-usuario   # crea el primer usuario (se recomienda rol admin)
npm start
```

Luego abre <http://localhost:3000> en el navegador e ingresa con el usuario creado.

## Versión portable para Windows

Para instalar en el equipo de recepción sin instalar Node.js:

```bash
npm run empaquetar
```

Genera `dist/Serena/` y `dist/Serena-<versión>-portable.zip` (≈ 32 MB). Hay que generarlo en Windows x64,
porque incluye el `node.exe` del equipo donde se ejecuta. Se copia la carpeta `Serena` al equipo y se abre
**«Iniciar Serena.cmd»**: la primera vez pide crear la administradora; después enciende el servidor y abre
el navegador. Los datos quedan en `Serena\datos\`. Para actualizar, se reemplaza solo la carpeta `app`.
Las instrucciones para el negocio están en `empaquetado/LEEME.txt` (va dentro del paquete).

## Roles

| Acción                                      | Recepcionista | Administradora |
|---------------------------------------------|:-------------:|:--------------:|
| Agendar, editar y reagendar citas           | ✅            | ✅             |
| Marcar como atendida y cancelar             | ✅            | ✅             |
| Borrar citas definitivamente                | ❌            | ✅             |
| Cambiar su propia contraseña                | ✅            | ✅             |
| Crear, editar y desactivar usuarios         | ❌            | ✅             |

El primer usuario se crea con `npm run crear-usuario` (se recomienda que sea administradora).
Después, la administradora gestiona los usuarios desde la página con el botón **👥 Usuarios**:
crear, cambiar nombre y rol, poner una contraseña nueva a quien la olvidó, y desactivar o reactivar
(desactivar cierra su sesión de inmediato; sus citas se conservan). Nadie puede desactivarse ni
cambiarse el rol a sí misma, y siempre queda al menos una administradora activa.

Cada persona cambia su propia contraseña haciendo clic en su nombre (arriba a la derecha).

Si nadie puede ingresar (por ejemplo, la administradora olvidó su contraseña), en el equipo del
servidor se usa `npm run cambiar-clave`.

## Configuración

Variables de entorno opcionales:

| Variable  | Por defecto          | Para qué sirve                                                        |
|-----------|----------------------|-----------------------------------------------------------------------|
| `PORT`    | `3000`               | Puerto del servidor.                                                  |
| `HOST`    | `127.0.0.1`          | `0.0.0.0` para abrirlo a la red local (usar desde el celular).        |
| `RUTA_BD` | `data/serena.db`     | Ubicación del archivo de la base de datos.                            |
| `RUTA_CLAVE` | `~/.serena/serena.key` | Archivo con la clave de cifrado (fuera de la carpeta del proyecto). |
| `RUTA_RESPALDOS` | `data/respaldos` | Carpeta de respaldos. Mejor en otro disco, USB o carpeta en la nube. |
| `HTTPS` | `auto` | `auto`: HTTPS cuando `HOST` no es solo este equipo. `1` siempre, `0` nunca. |
| `RUTA_CERTIFICADOS` | `~/.serena/certificados` | Autoridad local y certificado del servidor para HTTPS. |

Horario de atención, servicios y profesionales se cambian en `server/config.js`.

### Red local y HTTPS

Con `HOST=0.0.0.0` (o «Iniciar Serena (red local).cmd» en la versión portable) el servidor se abre
al wifi del local y usa **HTTPS** automáticamente, para que contraseñas y datos de las clientas no
viajen en claro. En el mismo puerto, lo que llegue por `http://` se redirige a `https://`.

- La primera vez se crea una **autoridad de certificación local** («Serena CA local», 10 años) en
  `RUTA_CERTIFICADOS`, y con ella un certificado del servidor con las IP y el nombre del equipo.
  Si cambian las IP, el certificado del servidor se renueva solo; la autoridad no cambia.
- Para que los navegadores no muestren «La conexión no es privada», se instala la autoridad una vez:
  en los celulares desde `http://<ip>:3000/certificado.html` (instrucciones para Android e iPhone);
  en el equipo de recepción con `npm run instalar-certificado` (Windows, almacén del usuario).
- La consola muestra las direcciones para los celulares y la huella SHA-256 de la autoridad.
- La clave privada de la autoridad (`serena-ca.key`) no debe salir del equipo: con ella se podrían
  falsificar certificados para los celulares que confían en Serena.

## Seguridad de los datos y respaldos

- **Cifrado:** el nombre y el teléfono de las clientas se guardan cifrados (AES-256-GCM).
  La clave se crea sola la primera vez que arranca el servidor, en `RUTA_CLAVE`
  (por defecto `C:\Users\<usuario>\.serena\serena.key`).
  **Guarda una copia de ese archivo en una USB o lugar seguro fuera del local:** sin él no se
  pueden leer los datos ni los respaldos. Si el servidor no la encuentra, no arranca (no crea otra).
- **Respaldos automáticos:** mientras el servidor está encendido se hace un respaldo cifrado cada
  4 horas (y al arrancar si el último es más viejo). Se conservan los 90 más recientes.
  Respaldo inmediato: `npm run respaldar`.
- **Recuperar:** con el servidor apagado, `npm run restaurar` muestra los respaldos, pide confirmación
  y reemplaza la base. La base anterior no se borra: queda como `serena.db.antes-de-restaurar-<fecha>`.
  Para restaurar en otro equipo, copia también el archivo de clave a `RUTA_CLAVE`.
- **Cortes de energía:** la base usa WAL con `synchronous=FULL`; al arrancar se revisa que no esté
  dañada y, si lo está, el servidor indica cómo restaurar.
- **Recomendado:** activar BitLocker en el disco de Windows, para que un equipo robado no exponga
  la clave ni las contraseñas.

## Avisos por Telegram (opcional)

Serena envía al Telegram de una persona del equipo la agenda del día (8:00 AM), las citas nuevas,
reagendadas o canceladas (menos las que hace ella misma) y un recordatorio 15 minutos antes de cada
una de sus citas. Para activarlo: `npm run telegram` (crear el bot con @BotFather, pegar el token y
enviarle al bot el código que muestra la consola). El mismo comando envía una prueba o lo desactiva.
Desde la página, la administradora tiene el botón **🔔 Avisos**: ve si están activos y si hay avisos
que no se pudieron enviar (el botón muestra un punto rojo), envía una prueba y los pausa o reanuda.

- Necesita internet en el equipo de recepción, solo de salida (no hay que abrir puertos).
- Cada aviso se guarda cifrado en la base antes de enviarse; sin internet se reintenta
  (1, 2, 4… hasta 30 minutos) y se descarta cuando ya no sirve (por ejemplo, la cita ya empezó).
- Los mensajes llevan el nombre de la clienta, no el teléfono. Los chats con bots de Telegram no
  tienen cifrado de extremo a extremo.
- El token del bot y el chat se guardan cifrados en la base (tabla `ajustes`).
- Horas y minutos en `server/config.js`: `HORA_AGENDA_DIARIA`, `MINUTOS_RECORDATORIO`.

## Pruebas

```bash
npm test
```

## Estructura

```
server/          servidor (Express + SQLite)
  config.js      horario, servicios, profesionales y ajustes
  db.js          base de datos y migraciones
  reservas.js    reglas de negocio de las citas
  auth.js        usuarios, contraseñas y sesiones
  cifrado.js     clave de cifrado y cifrado AES-256-GCM
  respaldos.js   respaldos cifrados y restauración
  notificaciones.js  avisos por Telegram (cola con reintentos)
  app.js         rutas de la API
  scripts/       crear-usuario, cambiar-clave, respaldar, restaurar y telegram
  test/          pruebas de la API
source/          página web (HTML, CSS y JavaScript sin frameworks)
empaquetado/     versión portable: empaquetar.js, lanzadores .cmd y LEEME.txt
data/            base de datos y respaldos (no se suben al repositorio)
```
