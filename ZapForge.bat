@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul 2>nul
cd /d "%~dp0"
set "LOG_UNICODE=1"

rem ============================================================================
rem  ZapForge Engine — Inicializador Principal
rem  Flags: --direto | --login | --diag | --sair | --rapido | --atualizar
rem ============================================================================

title ZAPFORGE // ENGINE

for /f "delims=" %%E in ('echo prompt $E^| cmd') do set "ESC=%%E"
set "C_RST=%ESC%[0m"
set "C_BOLD=%ESC%[1m"
set "C_CYN=%ESC%[38;2;6;182;212m"
set "C_CL=%ESC%[38;2;103;232;249m"
set "C_ESM=%ESC%[38;2;16;185;129m"
set "C_AMB=%ESC%[38;2;245;158;11m"
set "C_RED=%ESC%[38;2;239;68;68m"
set "C_SLT=%ESC%[38;2;100;116;139m"

cls
echo.
echo   %C_CYN%%C_BOLD%ZAPFORGE%C_RST% %C_SLT%//%C_RST% %C_CL%WHATSAPP AUTOMATION ENGINE%C_RST%
echo   %C_SLT%────────────────────────────────────────────────────────%C_RST%

where node >nul 2>nul && goto :node_ok
for %%D in ("%ProgramFiles%\nodejs" "%ProgramFiles(x86)%\nodejs" "%LocalAppData%\Programs\nodejs" "%NVM_SYMLINK%") do (
	if exist "%%~D\node.exe" (
		set "PATH=%%~D;%PATH%"
		goto :node_ok
	)
)
goto :sem_node

:node_ok
set "NODE_VER="
for /f "delims=" %%V in ('node -v 2^>nul') do set "NODE_VER=%%V"
set "NODE_MAJOR=%NODE_VER:v=%"
for /f "tokens=1 delims=." %%M in ("%NODE_MAJOR%") do set "NODE_NUM=%%M"
if %NODE_NUM% LSS 20 goto :node_velho

set "MODO=painel"
set "EXTRA_FLAGS="
for %%A in (%*) do (
	if /i "%%~A"=="--diag"      set "MODO=diag"
	if /i "%%~A"=="--doctor"    set "MODO=diag"
	if /i "%%~A"=="--direto"    set "MODO=direto"
	if /i "%%~A"=="--bot"       set "MODO=direto"
	if /i "%%~A"=="--start"     set "MODO=direto"
	if /i "%%~A"=="--login"     set "MODO=login"
	if /i "%%~A"=="--sair"      set "MODO=sair"
	if /i "%%~A"=="--logout"    set "MODO=sair"
	if /i "%%~A"=="--atualizar" set "MODO=atualizar"
	if /i "%%~A"=="--rapido"    set "EXTRA_FLAGS=--rapido"
)

if "%MODO%"=="diag" (
	call "%~dp0Diagnostico.bat" %EXTRA_FLAGS%
	exit /b %errorlevel%
)
if "%MODO%"=="sair" (
	call "%~dp0Sair.bat"
	exit /b %errorlevel%
)
if "%MODO%"=="atualizar" (
	echo   %C_CYN%▸%C_RST% Atualizando yt-dlp...
	if exist "bin\yt-dlp.exe" bin\yt-dlp.exe -U
	echo   %C_ESM%✔%C_RST% Ferramentas atualizadas.
	timeout /t 2 /nobreak >nul 2>nul
)

if exist "scripts\boot.js" (
	node scripts\boot.js %*
	if errorlevel 1 goto :parou
)

if not exist "node_modules" (
	echo.
	echo   %C_AMB%▸%C_RST% Instalando dependencias...
	call npm install --no-fund --no-audit --loglevel=error
	if errorlevel 1 goto :erro_install
	echo   %C_ESM%✔%C_RST% Dependencias instaladas.
)

if not exist ".env" (
	echo.
	echo   %C_AMB%▸%C_RST% Configurando .env inicial...
	node scripts\setup.js
)

if "%MODO%"=="login" (
	title ZAPFORGE // CONECTAR CONTA
	node src\index.js --login
	set "COD=%errorlevel%"
	goto :checar_saida
)

if "%MODO%"=="direto" goto :iniciar_direto

title ZAPFORGE // DASHBOARD
set "ZF_SEMANIM=1"
node scripts\launcher.js --skip-intro
set "COD=%errorlevel%"
goto :checar_saida

:iniciar_direto
title ZAPFORGE // ONLINE
set "ZF_SUPERVISED=1"
node src\index.js
set "COD=%errorlevel%"
if "%COD%"=="42" (
	echo.
	echo   %C_CYN%↻%C_RST% Reiniciando ZapForge Engine...
	timeout /t 1 /nobreak >nul 2>nul
	goto :iniciar_direto
)

:checar_saida
if "%COD%"=="0" goto :fim_ok
if "%COD%"=="130" goto :fim_ok
if "%COD%"=="-1073741510" goto :fim_ok
goto :fim_erro

:fim_ok
if exist "scripts\boot.js" node scripts\boot.js --fim "ZapForge encerrado."
timeout /t 1 /nobreak >nul 2>nul
exit /b 0

:fim_erro
title ZAPFORGE // ERRO %COD%
if exist "scripts\boot.js" (
	node scripts\boot.js --fim "Processo encerrado com erro - codigo %COD%." --erro
) else (
	echo.
	echo   %C_RED%✖%C_RST% Encerrou com erro, codigo %COD%.
)
echo.
pause
exit /b %COD%

:sem_node
title ZAPFORGE // NODE AUSENTE
echo.
echo   %C_RED%[ ERRO ]%C_RST% Node.js nao encontrado. Instale o Node 20+ em %C_CL%https://nodejs.org%C_RST%
echo.
pause
exit /b 1

:node_velho
title ZAPFORGE // NODE DESATUALIZADO
echo.
echo   %C_AMB%[ AVISO ]%C_RST% Node %NODE_VER% detectado. Exige Node 20 ou superior: %C_CL%https://nodejs.org%C_RST%
echo.
pause
exit /b 1

:parou
title ZAPFORGE // INTERROMPIDO
echo.
echo   %C_AMB%[ AVISO ]%C_RST% Inicializacao interrompida acima.
echo.
pause
exit /b 1

:erro_install
title ZAPFORGE // FALHA NPM
echo.
echo   %C_RED%[ ERRO ]%C_RST% npm install falhou. Verifique sua conexao e tente novamente.
echo.
pause
exit /b 1
