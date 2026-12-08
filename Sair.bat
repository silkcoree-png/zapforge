@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul 2>nul
cd /d "%~dp0"
set "LOG_UNICODE=1"

title ZAPFORGE // DESCONECTAR SESSAO

for /f "delims=" %%E in ('echo prompt $E^| cmd') do set "ESC=%%E"
set "C_RST=%ESC%[0m"
set "C_CYN=%ESC%[38;2;6;182;212m"
set "C_CL=%ESC%[38;2;103;232;249m"
set "C_ESM=%ESC%[38;2;16;185;129m"
set "C_AMB=%ESC%[38;2;245;158;11m"
set "C_RED=%ESC%[38;2;239;68;68m"

cls

where node >nul 2>nul && goto :node_ok
for %%D in ("%ProgramFiles%\nodejs" "%ProgramFiles(x86)%\nodejs" "%LocalAppData%\Programs\nodejs" "%NVM_SYMLINK%") do (
	if exist "%%~D\node.exe" (
		set "PATH=%%~D;%PATH%"
		goto :node_ok
	)
)

echo   %C_RED%[ ERRO ]%C_RST% Node.js nao encontrado.
echo.
pause
exit /b 1

:node_ok
if exist "scripts\boot.js" node scripts\boot.js --mini "ENCERRAR SESSAO"

if not exist "session\creds.json" (
	echo   %C_AMB%[ AVISO ]%C_RST% Nenhuma sessao salva em session\.
	echo.
	pause
	exit /b 0
)

set "BOT_PID="
for /f "delims=" %%P in ('node -e "const fs=require('fs');try{const d=JSON.parse(fs.readFileSync('data/bot.pid','utf8'));process.kill(d.pid,0);console.log(d.pid)}catch{}" 2^>nul') do set "BOT_PID=%%P"

if defined BOT_PID (
	echo   %C_AMB%[ AVISO ]%C_RST% Processo ativo detectado ^(PID %BOT_PID%^).
	choice /c SN /n /m "  Encerrar o bot e apagar a sessao salva? [S/N]: "
) else (
	choice /c SN /n /m "  Apagar o login atual do WhatsApp? [S/N]: "
)

if errorlevel 2 (
	echo.
	echo   %C_CYN%[ OK ]%C_RST% Operacao cancelada.
	echo.
	timeout /t 2 /nobreak >nul 2>nul
	exit /b 0
)

if defined BOT_PID (
	echo.
	echo   %C_CYN%▸%C_RST% Encerrando PID %BOT_PID%...
	taskkill /PID %BOT_PID% /T /F >nul 2>nul
	del /f /q "data\bot.pid" >nul 2>nul
	timeout /t 1 /nobreak >nul 2>nul
)

echo.
node src\index.js --logout
if errorlevel 1 goto :falhou

if exist "scripts\boot.js" node scripts\boot.js --fim "Sessao removida. Abra o ZapForge.bat para parear novamente."
goto :fim

:falhou
if exist "scripts\boot.js" node scripts\boot.js --fim "Nao foi possivel desconectar." --erro

:fim
echo.
pause
exit /b 0
