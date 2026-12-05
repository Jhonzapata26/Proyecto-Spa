@echo off
title Serena - Cambiar clave
call "%~dp0app\entorno.cmd" || goto fin
"%SERENA_NODE%" --disable-warning=ExperimentalWarning "%SERENA_APP%\server\scripts\cambiar-clave.js"
:fin
echo.
pause
