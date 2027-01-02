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
rem Require the user to explicitly approve one project root for this Local Agent session.
set "DEVMATE_ALLOWED_PROJECT_ROOTS="
set /p "DEVMATE_ALLOWED_PROJECT_ROOTS=Enter the full path of the one project folder DevMate may access: "
if not defined DEVMATE_ALLOWED_PROJECT_ROOTS (
  echo Local Agent not started: an approved project folder is required.
) else (
  rem Start the authenticated Local Agent in a separate window.
  start "DevMate Local Agent" /D "%~dp0" cmd /k "set DEVMATE_ALLOWED_PROJECT_ROOTS=%DEVMATE_ALLOWED_PROJECT_ROOTS% ^& timeout /t 3 /nobreak >nul ^& node bin\agent.js"
)
set HOST=127.0.0.1
node server.js
popd
pause
