@echo off
REM ==================================================================
REM  Lerote Senhas - abre o TOTEM em tela cheia com impressao direta
REM  (sem janela de "Salvar/Imprimir"). Imprime na impressora PADRAO
REM  do Windows deste computador.
REM
REM  Ajuste o endereco do servidor abaixo:
set SERVIDOR=http://10.12.10.7:3002
REM ==================================================================

set PERFIL=%LOCALAPPDATA%\LeroteSenhas\perfil-totem
set CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe
if not exist "%CHROME%" set CHROME=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe

REM --kiosk           tela cheia, sem barras (sair: Alt+F4)
REM --kiosk-printing  imprime direto na impressora padrao, sem dialogo
REM --user-data-dir   perfil separado: funciona mesmo com outro Chrome aberto
start "" "%CHROME%" --kiosk --kiosk-printing --user-data-dir="%PERFIL%" --no-first-run --disable-pinch --overscroll-history-navigation=0 --disable-features=TranslateUI "%SERVIDOR%/totem"
