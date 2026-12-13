@echo off
title Folio - Visor Revista PDF
cd /d "%~dp0"
echo Iniciando Folio Visor Revista PDF...
start "" "http://127.0.0.1:4173"
node server.mjs
pause
