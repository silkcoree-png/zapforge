@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul 2>nul
cd /d "%~dp0"
set "LOG_UNICODE=1"
set "FALHOU=0"

title ZAPFORGE // DIAGNOSTICO

for /f "delims=" %%E in ('echo prompt $E^| cmd') do set "ESC=%%E"
set "C_RST=%ESC%[0m"
set "C_CYN=%ESC%[38;2;6;182;212m"
set "C_CL=%ESC%[38;2;103;232;249m"
set "C_ESM=%ESC%[38;2;16;185;129m"
set "C_AMB=%ESC%[38;2;245;158;11m"
set "C_RED=%ESC%[38;2;239;68;68m"
set "C_SLT=%ESC%[38;2;100;116;139m"

cls

where node >nul 2>nul && goto :node_ok
for %%D in ("%ProgramFiles%\nodejs" "%ProgramFiles(x86)%\nodejs" "%LocalAppData%\Programs\nodejs" "%NVM_SYMLINK%") do (
	if exist "%%~D\node.exe" (
		set "PATH=%%~D;%PATH%"
		goto :node_ok
	)
)

echo   %C_RED%[ ERRO ]%C_RST% Node.js nao encontrado. Instale o Node 20+ em %C_CL%https://nodejs.org%C_RST%
echo.
pause
exit /b 1

:node_ok
set "NODE_VER="
for /f "delims=" %%V in ('node -v 2^>nul') do set "NODE_VER=%%V"
set "NODE_MAJOR=%NODE_VER:v=%"
for /f "tokens=1 delims=." %%M in ("%NODE_MAJOR%") do set "NODE_NUM=%%M"
if %NODE_NUM% LSS 20 (
	echo   %C_AMB%[ AVISO ]%C_RST% Node %NODE_VER% encontrado, exige Node 20+.
	echo.
	pause
	exit /b 1
)

if exist "scripts\boot.js" (
	if /i "%~1"=="--rapido" (
		node scripts\boot.js --mini "DIAGNOSTICO DO SISTEMA" --rapido
	) else (
		node scripts\boot.js --mini "DIAGNOSTICO DO SISTEMA"
	)
)

if not exist "node_modules" (
	echo   %C_AMB%▸%C_RST% Instalando dependencias...
	call npm install --no-fund --no-audit --loglevel=error
	if errorlevel 1 (
		set "FALHOU=1"
		goto :resultado
	)
)

if not exist ".env" (
	echo   %C_AMB%▸%C_RST% Criando .env inicial...
	node scripts\setup.js
)

echo   %C_CYN%▸%C_RST% %C_CL%[1/2] Verificando ambiente, rede e APIs...%C_RST%
node scripts\doctor.js --no-banner
if errorlevel 1 set "FALHOU=1"
echo.

echo   %C_CYN%▸%C_RST% %C_CL%[2/2] Validando motor WebP, audio e modulos...%C_RST%
node scripts\selftest.js --no-banner
if errorlevel 1 set "FALHOU=1"

:resultado
if "%FALHOU%"=="1" (
	if exist "scripts\boot.js" (
		node scripts\boot.js --fim "Diagnostico apontou falhas acima. Corrija e rode novamente." --erro
	) else (
		echo   %C_RED%[ ERRO ] Diagnostico encontrou falhas.%C_RST%
	)
	goto :fim
)

if exist "scripts\boot.js" (
	node scripts\boot.js --fim "Sistema 100%% operacional. Abra o ZapForge.bat para iniciar."
) else (
	echo   %C_ESM%[ OK ] Sistema 100%% operacional.%C_RST%
)

:fim
echo.
pause
exit /b %FALHOU%
