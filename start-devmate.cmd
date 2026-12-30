@echo off
setlocal
title DevMate
if not exist package.json (
  echo ERROR: Run this file from the extracted DevMate folder.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Dependencies missing. Run install-windows.cmd first.
  pause
  exit /b 1
)
echo Starting DevMate...
echo Dashboard: http://localhost:3000
echo Keep this window open while using DevMate.
echo Press Ctrl+C to stop the local server.
start "" cmd /c "timeout /t 4 /nobreak >nul ^& start http://localhost:3000"
set HOST=127.0.0.1
node server.js
pause
