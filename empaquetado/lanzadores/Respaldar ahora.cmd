@echo off
title Serena - Respaldar ahora
call "%~dp0app\entorno.cmd" || goto fin
"%SERENA_NODE%" --disable-warning=ExperimentalWarning "%SERENA_APP%\server\scripts\respaldar.js"
:fin
echo.
pause
