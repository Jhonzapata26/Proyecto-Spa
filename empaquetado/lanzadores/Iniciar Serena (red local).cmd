@echo off
rem Igual que "Iniciar Serena.cmd", pero abierto al wifi del local para usarlo desde celulares.
rem Usa HTTPS con el certificado propio de Serena (ver LEEME.txt).
set "HOST=0.0.0.0"
call "%~dp0Iniciar Serena.cmd"
