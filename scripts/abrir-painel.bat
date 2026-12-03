@echo off
REM ==================================================================
REM  Lerote Senhas - abre o PAINEL (TV) em tela cheia, com som e voz
REM  liberados automaticamente (sem precisar tocar na tela).
REM
REM  Ajuste o endereco do servidor abaixo:
set SERVIDOR=http://10.12.10.7:3002
REM ==================================================================

set PERFIL=%LOCALAPPDATA%\LeroteSenhas\perfil-painel
set CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe

start "" "%CHROME%" --kiosk --autoplay-policy=no-user-gesture-required --user-data-dir="%PERFIL%" --no-first-run --disable-features=TranslateUI "%SERVIDOR%/painel"
