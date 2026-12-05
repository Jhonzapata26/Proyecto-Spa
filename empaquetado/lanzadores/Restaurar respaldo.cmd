@echo off
title Serena - Restaurar respaldo
call "%~dp0app\entorno.cmd" || goto fin
"%SERENA_NODE%" --disable-warning=ExperimentalWarning "%SERENA_APP%\server\scripts\restaurar.js"
:fin
echo.
pause
