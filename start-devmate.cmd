@echo off
setlocal
title DevMate

rem Always launch from this script's own folder.
pushd "%~dp0"
if errorlevel 1 (
  echo ERROR: Could not open the DevMate folder.
  pause
  exit /b 1
)
if not exist package.json (
  echo ERROR: Run this file from the extracted DevMate folder.
  popd
  pause
  exit /b 1
)
if not exist node_modules (
  echo Dependencies missing. Run install-windows.cmd first.
  popd
  pause
  exit /b 1
)
if not defined PORT set "PORT=3000"
echo Starting DevMate...
echo Dashboard: http://localhost:%PORT%
echo Keep this window open while using DevMate.
echo Press Ctrl+C to stop the local server.
start "" cmd /c "timeout /t 4 /nobreak >nul ^& start http://localhost:%PORT%"
rem Start the authenticated Local Agent in a separate window for local project workflows.
start "DevMate Local Agent" /D "%~dp0" cmd /k "timeout /t 3 /nobreak >nul ^& node bin\agent.js"
set HOST=127.0.0.1
node server.js
popd
pause
