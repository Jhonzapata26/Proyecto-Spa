# Serena – Sistema de agendamiento

Sistema web de agendamiento de citas para **Serena Centro Estético**. Corre en el equipo de recepción
(app web local); cómo instalar y ejecutar está en `README.md`.

## Arquitectura

- **Servidor** (`server/`): Node.js ≥ 22.13 + Express 5 + SQLite con el módulo nativo `node:sqlite` (sin dependencias nativas). CommonJS.
  - `config.js` – **única fuente** de horario (`HORAS`), `SERVICIOS`, `PROFESIONALES` y ajustes (puerto, host, ruta BD, sesión, intentos de login). El navegador la recibe como `window.SERENA_CONFIG` en `GET /config.js`.
  - `db.js` – abre `data/serena.db`, PRAGMAs (WAL, `synchronous=FULL`, foreign keys) y migraciones por `PRAGMA user_version` (agregar migraciones nuevas al final del arreglo, nunca editar las aplicadas). Migración 2: columna `hora_fin`. Migración 3 (función JS): tabla `ajustes` (con `prueba_clave`) y cifrado de `cliente`/`telefono` existentes. Las migraciones pueden ser SQL o `(db, cifrador) => {}`. Al abrir: `quick_check` (si falla, `ErrorBDDanada`) y carga/verifica la clave; `cifradorDe(db)` da el cifrador.
  - `cifrado.js` – clave maestra de 32 bytes en `RUTA_CLAVE` (por defecto `~/.serena/serena.key`, fuera del proyecto); solo se crea si la BD no tiene `prueba_clave` (nunca reemplaza una clave). HKDF deriva claves para campos (`"c1:" + base64(iv|tag|datos)`) y para respaldos. AES-256-GCM.
  - `respaldos.js` – `VACUUM INTO` → gzip → cifrado → `serena-<fecha>.respaldo` en `CARPETA_RESPALDOS` (escritura con fsync + rename). El servidor respalda al arrancar y cada `RESPALDO_CADA_HORAS`; conserva `RESPALDOS_A_CONSERVAR`. Restaurar revisa `integrity_check` y renombra la BD actual (con -wal/-shm) a `.antes-de-restaurar-<fecha>`.
  - `reservas.js` – reglas de negocio; el servidor es la autoridad (valida todo, no confía en el navegador).
  - `auth.js` – usuarios (scrypt), sesiones (token en cookie HttpOnly + SameSite=Strict; en BD solo el hash), bloqueo tras 5 intentos fallidos por IP, `requiereSesion` y `requiereRol`.
  - `app.js` – rutas; `crearApp(db)` separado de `index.js` para probar sin abrir puerto.
  - `index.js` – arranque; prepara certificados si usa HTTPS y pasa `certificadoCA` a `crearApp` (sirve `/serena-ca.crt`). Con `ABRIR_NAVEGADOR=1` abre la página al estar listo; si el puerto está ocupado, solo abre el navegador (Serena ya estaba encendida). Ojo: en Express 5 el callback de `listen` también recibe el error.
  - `certificados.js` – HTTPS sin dependencias: arma X.509 en DER a mano (EC P-256, ECDSA-SHA256). CA local (`serena-ca.crt/.key`, 10 años, pathlen 0) + certificado de servidor (397 días, EKU serverAuth, SAN con `direccionesLocales()`: localhost, hostname, hostname.local, 127.0.0.1, ::1 e IPv4 de la red). `prepararCertificados` renueva el del servidor si cambian IP/nombres, vence en < 30 días o no es de la CA; la CA solo se crea si falta. Verificado con `openssl verify -x509_strict`.
  - `servidor-web.js` – `crearServidorWeb(app, tls)`: sin `tls`, HTTP normal; con `tls`, un `net.Server` que mira el primer byte (0x16 = TLS) y reparte entre HTTPS (la app) y HTTP (301 a https, salvo `PERMITIDAS_SIN_TLS`: `/certificado.html`, `/serena-ca.crt`, `style.css`, logo). `config.usaHttps`: `HTTPS=auto` lo activa si `HOST` no es 127.0.0.1/localhost/::1.
  - `comandos.js` – `comando('restaurar')` da `npm run restaurar` o `«Restaurar respaldo.cmd»` si `SERENA_PORTABLE=1`: usarlo en todo mensaje de consola que nombre un comando. `db.avisarClaveNueva(db)` avisa (en servidor y scripts) si se acaba de crear la clave.
  - `scripts/crear-usuario.js` – `npm run crear-usuario` (`--si-no-hay`: solo si no existe ningún usuario; el primero se reintenta hasta 3 veces); `scripts/cambiar-clave.js` – `npm run cambiar-clave` (lista usuarios, cambia la contraseña y cierra sus sesiones); `npm run respaldar` (respaldo inmediato); `npm run restaurar` (servidor apagado: elegir respaldo y confirmar escribiendo RESTAURAR); `npm run instalar-certificado` (CA local al almacén Root del usuario de Windows con `certutil -user`). Los interactivos usan `scripts/consola.js` (preguntas por consola, contraseña oculta).
  - `test/api.test.js` – `npm test` (node:test, BD en memoria). `test/usuarios.test.js` – gestión de usuarios y contraseñas. `test/https.test.js` – certificados, TLS validado contra la CA, redirección HTTP y cookie Secure. `test/respaldos.test.js` – cifrado, migración, respaldo/restauración y BD dañada (carpeta temporal).
- **Versión portable** (`empaquetado/`): `npm run empaquetar` (solo Windows x64) arma `dist/Serena/` + zip: `app/` (node.exe del equipo, `server/` sin `test/`, `source/`, solo dependencias de producción, `entorno.cmd`), lanzadores `.cmd` (Iniciar Serena, Iniciar Serena (red local) = `HOST=0.0.0.0`, Instalar certificado, Crear usuario, Cambiar clave, Respaldar ahora, Restaurar respaldo) y `LEEME.txt`. `entorno.cmd` fija `RUTA_BD`/`RUTA_RESPALDOS` en `Serena\datos\` y `SERENA_PORTABLE=1`; la clave sigue en `~/.serena`. Los `.cmd` van en ASCII (sin tildes) y se escriben con CRLF al empaquetar. `dist/` está en `.gitignore`.
- **API** (todas bajo `/api`, JSON; errores como `{ codigo, mensaje }`):
  - `POST/GET/DELETE /sesion` (ingresar / usuario actual / salir) · `POST /sesion/clave` `{ claveActual, claveNueva }` (la propia; cierra las otras sesiones del usuario).
  - Solo admin: `GET/POST /usuarios` · `PATCH /usuarios/:id` `{ nombre, rol, activo }` · `POST /usuarios/:id/clave` `{ clave }` (cierra sus sesiones). No se borran usuarios: se desactivan (cierra sus sesiones). Nadie se desactiva ni se cambia el rol a sí mismo; siempre queda una admin activa.
  - `GET /reservas?fecha=` (día) · `GET /reservas?estado=agendada` (pendientes) · `GET /reservas/ocupadas?fecha&profesional&excluir` (devuelve `[{ hora, horaFin }]`) · `GET /reservas/:id`.
  - `POST /reservas` · `PATCH /reservas/:id` · `POST /reservas/:id/cancelar` · `POST /reservas/:id/atender` · `DELETE /reservas/:id` (solo admin).
  - Las peticiones que cambian datos deben llevar la cabecera `X-Serena: 1` (protección CSRF).
  - Códigos: `DATOS_INVALIDOS` 400, `SIN_SESION`/`CREDENCIALES` 401, `NO_AUTORIZADO` 403, `NO_EXISTE` 404, `HORA_OCUPADA`/`NO_EDITABLE`/`USUARIO_EXISTE` 409, `DEMASIADOS_INTENTOS` 429.
- **Página** (`source/`): HTML + CSS + JavaScript puro, sin frameworks ni módulos ES. Express la sirve como archivos estáticos.
  - `img/logo-serena.svg` – logo (badge del header, login y favicon).
  - `index.html` (app) y `login.html` (ingreso). Orden de scripts: `config.js` → `api.js` → `utils.js` → secciones → `app.js`.
  - Distribución: en escritorio (≥ 960px) resumen arriba; formulario y citas a la izquierda; horario a la derecha, fijo (sticky) y con scroll propio. En celular, una columna: resumen → formulario → horario → citas.
  - `js/api.js` – `ReservasAPI`: única capa que habla con el servidor (`fetch`). Un 401 redirige a `login.html`; sin red lanza `SIN_CONEXION`.
  - `js/utils.js` – `Utils`: fechas/horas (`formatoRango`), catálogos (llena los `<select>` de servicio y profesional desde `SERENA_CONFIG`), `selectorHoras` (pareja de selects inicio/fin: el fin solo ofrece horas que no se cruzan; `finesPosibles` repite la regla del servidor), `confirmar` (segunda confirmación), aviso (toast), `el()` para crear nodos con `textContent` (nunca `innerHTML` con datos de clientas) y eventos entre secciones.
  - `js/formulario.js` – formulario "Nueva reserva": validación, horas disponibles, prellenado desde el horario.
  - `js/horario.js` – "Horario del día": navegación entre días, cuadrícula con una fila por franja (separador "Almuerzo") y una columna por profesional; cada cita abarca las filas de su inicio a su fin (atendidas con ✓); cupos libres; clic en un cupo libre prellena el formulario con esa hora y profesional, clic en reserva abre el detalle. Al cambiar de día se ubica en la hora actual.
  - `js/resumen.js` – fila "Resumen del día": citas de hoy, atendidas, por cerrar y cupos libres que quedan hoy.
  - `js/citas.js` – "Citas agendadas": pendientes; las vencidas sin cerrar salen primero con etiqueta "Por cerrar".
  - `js/detalle.js` – diálogo de la cita: ver, editar, marcar atendida, cancelar y borrar.
  - `js/usuarios.js` – "Cambiar mi contraseña" (clic en el nombre del header) y diálogo "Usuarios" de la admin (lista, crear, editar, contraseña nueva, desactivar/reactivar con confirmación).
  - `js/app.js` – sesión (nombre/rol en el header, clase `rol-<rol>` en `<body>`, botón Usuarios solo admin, emite `sesion:lista`, botón Salir), refresco automático cada 5 min y aviso si falla una carga.
  - `js/login.js` – página de ingreso (con HTTPS muestra el enlace a `certificado.html`).
  - `certificado.html` – instrucciones para instalar la CA (Android, iPhone, Windows). Se abre también por HTTP: sin JS ni datos del servidor.
- Las secciones se comunican con eventos en `document` (`Utils.emitir/escuchar`): `reservas:cambiaron`, `reserva:prellenar`, `reserva:abrir`, `horario:ir-a`, `sesion:lista`.

## Reglas de negocio

- Cada cita tiene hora de inicio (`hora`, una de `HORAS`) y de finalización (`horaFin`): el final de una franja, sin cruzar el almuerzo ni pasar del cierre (6:30 PM).
- Las citas de una misma profesional no se cruzan (`hora < otra.horaFin && horaFin > otra.hora`); Ximena y María sí pueden atender a la vez. El servidor lo verifica en una transacción; el índice único parcial `reservas_sin_cruce` (mismo inicio) es una garantía extra.
- Al editar solo la hora de inicio, la cita conserva su duración.
- Estados: `agendada` → `atendida` (solo desde el día de la cita) o `cancelada` (queda en historial y libera la hora). "Por cerrar" = agendada cuya hora de fin ya pasó. Solo las `agendada` se editan. Borrar es definitivo y solo para `admin`.
- No se agenda ni se reagenda a una hora que ya pasó.
- Roles: `recepcionista` (agenda, edita, cancela, atiende) y `admin` (además borra citas y gestiona usuarios). La UI oculta "Borrar" y "Usuarios" con CSS (`body:not(.rol-admin)`), pero quien decide es el servidor.
- Cancelar y borrar piden segunda confirmación; editar avisa que se reemplazan los datos (HU #06).

## Detalles técnicos a recordar

- El aviso (toast) es un `popover` para verse por encima de los `<dialog>` abiertos.
- El evento `close` de `<dialog>` llega con retraso: no limpiar estado en él si el diálogo ya se reabrió.
- La Content-Security-Policy no permite scripts ni estilos en línea: todo JS/CSS va en archivos.
- `node:sqlite` emite un ExperimentalWarning en Node 22; los scripts de npm lo silencian con `--disable-warning=ExperimentalWarning`.

## Requerimientos (resumen de `Documentation/Documento con Especificación de Requerimientos.pdf`)

`Documentation/` está en `.gitignore`: el PDF solo existe en el equipo del usuario.

**Funcionales**
- RF1 Registrar reserva: nombre y teléfono de la clienta, servicio, fecha, hora y profesional asignada. ✅
- RF2 Mostrar por día las horas reservadas y con qué servicio; ver reservas pasadas. ✅
- RF4 Modificar reservas: editar, cancelar (doble confirmación; la hora queda libre) y borrar. ✅
- RF5 Cerrar el servicio (marcar la cita como atendida). ✅
- RF6 Sin dobles reservas; avisar antes de reemplazar datos; bloquear a usuarios no autorizados. ✅
- Mensajes: "se guardó con éxito" y aviso de error si no se puede guardar o conectar con el servidor. ✅

**Descartado por decisión del usuario (2026-11-23):** recordatorios y encuesta por WhatsApp (RF3 y encuesta de RF5) y sincronización con Google Calendar. El sistema no necesita internet.

**No funcionales**
- Refresco automático (HU dice cada 10 min; HU #07 dice ≤ 5 min): se usa 5 min. Un registro nuevo se ve de inmediato y el refresco no borra lo que se está escribiendo. ✅
- Interfaz intuitiva, procesos cortos, usable en el celular.
- Capacidad mínima: 1000 clientas. Aplicación ligera.
- Datos protegidos, cifrados (en tránsito y en reposo) y respaldados, sin pérdidas ante cortes de energía.
- Windows, portátil o de mesa, idealmente portable; base de datos local en el equipo de recepción.

## Datos del negocio

- **Servicios** y **profesionales** (Ximena, María): en `server/config.js`.
- **Horario de atención (por confirmar con el negocio):** franjas cada media hora de 9:00 AM a 6:00 PM, sin 12:00 ni 12:30 (almuerzo). Cada cita dura de su hora de inicio a su hora de finalización (múltiplos de 30 min).

## Guía de estilo

- La tarjeta **"Horario del día"** es la referencia visual: tarjetas con bordes redondeados (~24px), sombras suaves y difusas,
  encabezados con icono en badge (`.section-header`), bloques interactivos con hover (borde sólido, leve desplazamiento, sombra).
- **Paleta beige y blanco** (variables en `:root` de `style.css`): café caramelo `--primary-color: #8b6b4e`, beige arena `--secondary-color`,
  beige claro `--accent-soft`, fondo crema `--background-color`, tarjetas `--surface`, texto `--text-color` / `--text-muted`.
  Estados: `--error-*` (terracota), `--success-*` (verde oliva, atendida), `--warning-*` (ámbar, por cerrar).
- Usar siempre las variables CSS de `:root` en lugar de colores fijos. Botones genéricos: `.btn`, `.btn--primary`, `.btn--danger`, `.btn--danger-outline`, `.btn--link-danger`, `.btn--small` (botones dentro de filas).
- Debe verse bien en celular (media queries a 600px y 480px).
- Idioma de la interfaz y del código: español.

## Pendiente

- [x] Paso 5: cifrado en reposo (nombre y teléfono de las clientas), respaldos automáticos cifrados y recuperación (`npm run restaurar`). El resto de la BD (usuarios con hash, horarios) queda en claro: se recomienda BitLocker.
- [x] HTTPS en la red local (`HOST=0.0.0.0`) con CA local propia y redirección desde HTTP.
- [x] Gestión de usuarios desde la página (admin) y cambio de la propia contraseña. `npm run cambiar-clave` queda para cuando nadie puede ingresar.
- [ ] Confirmar con el negocio el horario de atención y el contador por cupos (17 franjas de media hora × 2 profesionales).
- [x] Empaquetar como app portable para Windows (`npm run empaquetar`). Pendiente opcional: icono/acceso directo propio y firma de código (hoy Windows SmartScreen puede advertir al abrir los .cmd descargados).
