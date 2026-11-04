@echo off
setlocal
chcp 65001 >nul
set "PYTHONUTF8=1"
pushd "%~dp0"
if errorlevel 1 exit /b 1
if not exist "windows_runtime.py" goto missing
if not exist ".venv\Scripts\python.exe" goto launcher
".venv\Scripts\python.exe" -c "import sys" >nul 2>nul
if errorlevel 1 goto launcher
".venv\Scripts\python.exe" -u "windows_runtime.py" --install %*
goto done
:launcher
where py >nul 2>nul
if errorlevel 1 goto python
py -3 -u "windows_runtime.py" --install %*
goto done
:python
where python >nul 2>nul
if errorlevel 1 goto missing
python -u "windows_runtime.py" --install %*
goto done
:missing
echo Python or windows_runtime.py is missing. Extract the repair ZIP beside app.py.
cmd /c exit 1
:done
set "RADAR_CODE=%errorlevel%"
popd
if not "%RADAR_CODE%"=="0" if /i not "%~1"=="--check" if /i not "%~1"=="--no-pause" pause
exit /b %RADAR_CODE%
