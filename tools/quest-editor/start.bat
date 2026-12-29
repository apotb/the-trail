@echo off
cd /d "%~dp0\..\.."
netstat -ano | findstr /R /C:":8765 .*LISTENING" >nul
if %ERRORLEVEL%==0 (
  start "" "http://127.0.0.1:8765"
  exit /b 0
)
start "" "http://127.0.0.1:8765"
node "tools\quest-editor\server.js"
