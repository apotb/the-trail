@echo off
cd /d "%~dp0\..\.."
netstat -ano | findstr /R /C:":8766 .*LISTENING" >nul
if %ERRORLEVEL%==0 (
  start "" "http://127.0.0.1:8766"
  exit /b 0
)
start "" "http://127.0.0.1:8766"
node "tools\bestiary-editor\server.js"
