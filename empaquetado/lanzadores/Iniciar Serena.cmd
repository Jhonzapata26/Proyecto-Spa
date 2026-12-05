@echo off
title Serena - no cierres esta ventana mientras uses el sistema
call "%~dp0app\entorno.cmd" || goto error

rem La primera vez pide crear la cuenta de la administradora.
"%SERENA_NODE%" --disable-warning=ExperimentalWarning "%SERENA_APP%\server\scripts\crear-usuario.js" --si-no-hay || goto error

set "ABRIR_NAVEGADOR=1"
"%SERENA_NODE%" --disable-warning=ExperimentalWarning "%SERENA_APP%\server\index.js" || goto error
exit /b 0

:error
echo.
echo Serena se detuvo por un error. Lee el mensaje de arriba.
pause
exit /b 1
