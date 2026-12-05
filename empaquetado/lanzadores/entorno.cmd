@echo off
rem Variables comunes de la version portable. La llaman los .cmd de la carpeta principal.
rem Raiz = carpeta "Serena" (la que contiene "app" y "datos").
for %%I in ("%~dp0..") do set "SERENA_RAIZ=%%~fI"
set "SERENA_APP=%SERENA_RAIZ%\app"
set "SERENA_NODE=%SERENA_APP%\node\node.exe"
set "SERENA_PORTABLE=1"
rem Los datos quedan junto a la aplicacion, en la carpeta "datos".
if not defined RUTA_BD set "RUTA_BD=%SERENA_RAIZ%\datos\serena.db"
if not defined RUTA_RESPALDOS set "RUTA_RESPALDOS=%SERENA_RAIZ%\datos\respaldos"
rem La clave de cifrado queda por defecto en la carpeta del usuario de Windows
rem (C:\Users\NOMBRE\.serena\serena.key), separada de los datos. Para cambiarla:
rem set "RUTA_CLAVE=D:\otra\carpeta\serena.key"
rem Tildes y emojis en la consola.
chcp 65001 >nul
if not exist "%SERENA_NODE%" (
    echo No se encontro "%SERENA_NODE%". La carpeta de Serena esta incompleta.
    exit /b 1
)
exit /b 0
