/* =========================================================
   Arma la versión portable para Windows:  npm run empaquetar
   Resultado en dist/:
     Serena/                      carpeta lista para copiar al equipo de recepción
       Iniciar Serena.cmd, ...    accesos de doble clic
       LEEME.txt                  instrucciones para el negocio
       app/                       programa: node.exe propio, server/, source/, node_modules/
       (datos/ se crea al iniciar: base de datos y respaldos)
     Serena-<versión>-portable.zip
   Usa el mismo node.exe con el que se ejecuta este script (debe ser Windows x64, Node ≥ 22.13).
   No incluye datos, pruebas ni documentación interna.
   ========================================================= */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, execSync } = require('node:child_process');

const RAIZ = path.join(__dirname, '..');
const DIST = path.join(RAIZ, 'dist');
const DESTINO = path.join(DIST, 'Serena');
const APP = path.join(DESTINO, 'app');
const LANZADORES = path.join(__dirname, 'lanzadores');
const paquete = require(path.join(RAIZ, 'package.json'));

function paso(texto) {
    console.log(`• ${texto}`);
}

function revisarRequisitos() {
    if (process.platform !== 'win32' || process.arch !== 'x64') {
        throw new Error('El empaquetado se hace en Windows x64: incluye el node.exe de este equipo.');
    }
    const [mayor, menor] = process.versions.node.split('.').map(Number);
    if (mayor < 22 || (mayor === 22 && menor < 13)) {
        throw new Error(`Se necesita Node 22.13 o superior (este es ${process.version}).`);
    }
}

/** Texto con saltos de línea de Windows (los .cmd y el LEEME los necesitan). */
function escribirCRLF(destino, texto, { bom = false } = {}) {
    const crlf = texto.replace(/\r?\n/g, '\r\n');
    fs.writeFileSync(destino, (bom ? '\uFEFF' : '') + crlf, 'utf8');
}

/** Carpetas de node_modules que son dependencias de producción (sin las de desarrollo). */
function dependenciasProduccion() {
    const salida = execSync('npm ls --omit=dev --all --parseable', { cwd: RAIZ, encoding: 'utf8' });
    return salida.split(/\r?\n/)
        .map((linea) => linea.trim())
        .filter((linea) => linea && path.resolve(linea) !== path.resolve(RAIZ));
}

async function copiarLicenciaNode(destino) {
    const url = `https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`;
    try {
        const respuesta = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!respuesta.ok) throw new Error(`HTTP ${respuesta.status}`);
        fs.writeFileSync(destino, await respuesta.text());
    } catch (error) {
        console.warn(`  ⚠️  No se pudo descargar la licencia de Node (${error.message}). Se deja el enlace.`);
        escribirCRLF(destino, `Node.js ${process.version} se distribuye bajo licencia MIT.\nTexto completo: ${url}\n`);
    }
}

async function main() {
    revisarRequisitos();
    console.log(`\n🌸 Empaquetando Serena ${paquete.version} (portable para Windows)\n`);

    paso('Limpiando dist/Serena');
    fs.rmSync(DESTINO, { recursive: true, force: true });
    fs.mkdirSync(path.join(APP, 'node'), { recursive: true });

    paso('Copiando el programa (server, source)');
    const sinPruebas = (origen) => !origen.split(path.sep).includes('test');
    fs.cpSync(path.join(RAIZ, 'server'), path.join(APP, 'server'), { recursive: true, filter: sinPruebas });
    fs.cpSync(path.join(RAIZ, 'source'), path.join(APP, 'source'), { recursive: true });
    for (const archivo of ['package.json', 'package-lock.json']) {
        fs.copyFileSync(path.join(RAIZ, archivo), path.join(APP, archivo));
    }

    paso('Copiando dependencias de producción');
    const dependencias = dependenciasProduccion();
    for (const carpeta of dependencias) {
        const relativa = path.relative(RAIZ, carpeta);
        fs.cpSync(carpeta, path.join(APP, relativa), { recursive: true });
    }
    console.log(`  ${dependencias.length} paquetes`);

    paso(`Copiando node.exe (${process.version})`);
    fs.copyFileSync(process.execPath, path.join(APP, 'node', 'node.exe'));
    await copiarLicenciaNode(path.join(APP, 'node', 'LICENSE'));

    paso('Creando accesos de doble clic y LEEME.txt');
    for (const nombre of fs.readdirSync(LANZADORES)) {
        const texto = fs.readFileSync(path.join(LANZADORES, nombre), 'utf8');
        const destino = nombre === 'entorno.cmd' ? path.join(APP, nombre) : path.join(DESTINO, nombre);
        escribirCRLF(destino, texto);
    }
    escribirCRLF(path.join(DESTINO, 'LEEME.txt'), fs.readFileSync(path.join(__dirname, 'LEEME.txt'), 'utf8'), { bom: true });

    paso('Probando el node.exe empaquetado');
    const version = execFileSync(path.join(APP, 'node', 'node.exe'), ['--version'], { encoding: 'utf8' }).trim();
    execFileSync(path.join(APP, 'node', 'node.exe'),
        ['--disable-warning=ExperimentalWarning', '-e', "require('./server/app'); require('node:sqlite')"],
        { cwd: APP, stdio: 'inherit' });
    console.log(`  ${version}: carga el servidor y SQLite`);

    const zip = path.join(DIST, `Serena-${paquete.version}-portable.zip`);
    paso(`Comprimiendo ${path.basename(zip)}`);
    fs.rmSync(zip, { force: true });
    // tar de Windows (bsdtar) crea .zip con -a según la extensión.
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(tar, ['-a', '-c', '-f', zip, '-C', DIST, 'Serena'], { stdio: 'inherit' });

    const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    console.log(`\n✅ Listo:\n   Carpeta: ${DESTINO}\n   Zip:     ${zip} (${mb(fs.statSync(zip).size)})\n`);
}

main().catch((error) => {
    console.error(`\n❌ ${error.message}\n`);
    process.exitCode = 1;
});
