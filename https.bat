@echo off
call "%~dp0start.bat" --https %*
exit /b %errorlevel%
