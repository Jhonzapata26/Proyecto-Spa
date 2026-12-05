/* =========================================================
   Instala la autoridad de certificación local de Serena en este equipo
   (Windows, usuario actual):  npm run instalar-certificado
   Así Edge y Chrome abren https://localhost sin advertencia cuando Serena
   está abierta a la red local. Windows pide confirmar con un aviso.
   Si la autoridad todavía no existe, la crea (la misma que usará el servidor).
   ========================================================= */
const { execFileSync } = require('node:child_process');
const config = require('../config');
const { prepararCertificados, direccionesLocales } = require('../certificados');

try {
    const tls = prepararCertificados({ carpeta: config.CARPETA_CERTIFICADOS, ...direccionesLocales() });
    console.log('\n🔒 Autoridad de certificación local de Serena');
    console.log(`   Archivo: ${tls.rutaCA}`);
    console.log(`   Huella (SHA-256): ${tls.huellaCA}\n`);

    if (process.platform !== 'win32') {
        console.log('Este comando instala el certificado solo en Windows. En otros sistemas, abre el archivo de arriba.\n');
        process.exit(0);
    }

    console.log('Windows va a preguntar si quieres instalar el certificado: responde "Sí".\n');
    execFileSync('certutil', ['-user', '-addstore', 'Root', tls.rutaCA], { stdio: 'inherit' });
    console.log('\n✅ Certificado instalado. Cierra y vuelve a abrir el navegador.');
    console.log('   En los celulares, entra a /certificado.html desde el navegador del celular.\n');
} catch (error) {
    console.error(`\n❌ No se pudo instalar el certificado: ${error.message}`);
    console.error('   Si respondiste "No" en el aviso de Windows, vuelve a intentarlo.\n');
    process.exitCode = 1;
}
