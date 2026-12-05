@echo off
title Serena - Crear usuario
call "%~dp0app\entorno.cmd" || goto fin
"%SERENA_NODE%" --disable-warning=ExperimentalWarning "%SERENA_APP%\server\scripts\crear-usuario.js"
:fin
echo.
pause
