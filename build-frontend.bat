@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0frontend"
if errorlevel 1 exit /b 1
where npm >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22.12 or newer LTS before building the frontend.
  goto failed
)
if /i "%~1"=="--check" goto check
call npm ci --no-fund --no-audit
if errorlevel 1 goto failed
call npm run build
if errorlevel 1 goto failed
echo Frontend type-check and build completed.
if /i not "%~1"=="--no-pause" pause
popd
exit /b 0
:check
call npm --version
if errorlevel 1 goto check_failed
if not exist "package-lock.json" goto check_failed
if not exist "dist\index.html" goto check_failed
echo Frontend build inputs and compiled assets: OK
popd
exit /b 0
:check_failed
popd
exit /b 1
:failed
echo Frontend build failed. Review the error above.
if /i not "%~1"=="--no-pause" pause
popd
exit /b 1
