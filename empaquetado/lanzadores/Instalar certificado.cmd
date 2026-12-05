@echo off
title Serena - Instalar certificado
call "%~dp0app\entorno.cmd" || goto fin
"%SERENA_NODE%" --disable-warning=ExperimentalWarning "%SERENA_APP%\server\scripts\instalar-certificado.js"
:fin
echo.
pause
